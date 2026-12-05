//! Summary statistics read from the comments slicers write into G-code.

use std::path::Path;

use anyhow::Result;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, BufReader};

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct GcodeStats {
    pub bytes: u64,
    pub layers: u32,
    pub max_z: f64,
    pub estimated_seconds: Option<u64>,
    pub filament_mm: Option<f64>,
    pub filament_cm3: Option<f64>,
    pub filament_g: Option<f64>,
    /// Bounding box of extruding moves: `[min_x, min_y, max_x, max_y]`.
    pub extents: Option<[f64; 4]>,
}

/// Tracks just enough machine state to know where plastic is laid down.
#[derive(Default)]
struct Machine {
    relative_xyz: bool,
    relative_e: bool,
    x: f64,
    y: f64,
    e: f64,
}

pub async fn read_stats(path: &Path) -> Result<GcodeStats> {
    let file = tokio::fs::File::open(path).await?;
    let bytes = file.metadata().await?.len();
    let mut stats = GcodeStats {
        bytes,
        ..Default::default()
    };
    let mut machine = Machine::default();
    let mut lines = BufReader::new(file).lines();
    while let Some(line) = lines.next_line().await? {
        apply_line(&mut stats, &line);
        apply_move(&mut stats, &mut machine, &line);
    }
    Ok(stats)
}

fn apply_line(stats: &mut GcodeStats, line: &str) {
    if !line.starts_with(';') {
        return;
    }
    if line == ";LAYER_CHANGE" {
        stats.layers += 1;
    } else if let Some(z) = line.strip_prefix(";Z:") {
        if let Ok(z) = z.trim().parse::<f64>() {
            stats.max_z = stats.max_z.max(z);
        }
    } else if let Some((key, value)) = line.trim_start_matches([';', ' ']).split_once(" = ") {
        let num = || value.trim().parse::<f64>().ok();
        match key {
            "estimated printing time (normal mode)" => {
                stats.estimated_seconds = parse_duration(value)
            }
            "filament used [mm]" => stats.filament_mm = num(),
            "filament used [cm3]" => stats.filament_cm3 = num(),
            "total filament used [g]" | "filament used [g]" => stats.filament_g = num(),
            _ => {}
        }
    }
}

fn apply_move(stats: &mut GcodeStats, m: &mut Machine, line: &str) {
    let code = line.split(';').next().unwrap_or("").trim();
    let mut words = code.split_whitespace();
    match words.next() {
        Some("G90") => m.relative_xyz = false,
        Some("G91") => m.relative_xyz = true,
        Some("M82") => m.relative_e = false,
        Some("M83") => m.relative_e = true,
        Some("G92") => {
            for w in words {
                if let Some(v) = w.strip_prefix('E').and_then(|v| v.parse().ok()) {
                    m.e = v;
                }
            }
        }
        Some("G0" | "G1" | "G2" | "G3") => {
            let (mut x, mut y, mut e) = (None, None, None);
            for w in words {
                let (axis, v) = w.split_at(1);
                let Ok(v) = v.parse::<f64>() else { continue };
                match axis {
                    "X" => x = Some(v),
                    "Y" => y = Some(v),
                    "E" => e = Some(v),
                    _ => {}
                }
            }
            let resolve = |cur: f64, v: Option<f64>| match v {
                Some(v) if m.relative_xyz => cur + v,
                Some(v) => v,
                None => cur,
            };
            let (nx, ny) = (resolve(m.x, x), resolve(m.y, y));
            let extruding = match e {
                Some(e) if m.relative_e => e > 0.0,
                Some(e) => e > m.e,
                None => false,
            };
            if let Some(e) = e {
                m.e = if m.relative_e { m.e + e } else { e };
            }
            // Only count extrusion inside the layer stack, not purge lines in start G-code.
            if extruding && stats.layers > 0 && (nx != m.x || ny != m.y) {
                let b = stats
                    .extents
                    .get_or_insert([f64::MAX, f64::MAX, f64::MIN, f64::MIN]);
                for (px, py) in [(m.x, m.y), (nx, ny)] {
                    b[0] = b[0].min(px);
                    b[1] = b[1].min(py);
                    b[2] = b[2].max(px);
                    b[3] = b[3].max(py);
                }
            }
            m.x = nx;
            m.y = ny;
        }
        _ => {}
    }
}

/// Checks that the print fits the printer described by `bed_shape` / `max_print_height`.
/// Returns a human-readable problem, if any.
pub fn check_fits(
    stats: &GcodeStats,
    bed_shape: Option<&str>,
    max_height: Option<&str>,
) -> Option<String> {
    const TOLERANCE: f64 = 0.5;
    if let Some(h) = max_height.and_then(|h| h.trim().parse::<f64>().ok())
        && h > 0.0
        && stats.max_z > h + TOLERANCE
    {
        return Some(format!(
            "print is {:.1} mm tall but the printer allows {h} mm",
            stats.max_z
        ));
    }
    let points: Vec<(f64, f64)> = bed_shape?
        .split(',')
        .filter_map(|p| {
            let (x, y) = p.trim().split_once('x')?;
            Some((x.parse().ok()?, y.parse().ok()?))
        })
        .collect();
    if points.len() < 3 {
        return None;
    }
    let [min_x, min_y, max_x, max_y] = stats.extents?;
    let bx = points
        .iter()
        .map(|p| p.0)
        .fold((f64::MAX, f64::MIN), |a, v| (a.0.min(v), a.1.max(v)));
    let by = points
        .iter()
        .map(|p| p.1)
        .fold((f64::MAX, f64::MIN), |a, v| (a.0.min(v), a.1.max(v)));
    let outside = min_x < bx.0 - TOLERANCE
        || max_x > bx.1 + TOLERANCE
        || min_y < by.0 - TOLERANCE
        || max_y > by.1 + TOLERANCE;
    outside.then(|| {
        format!(
            "print extends to X {min_x:.1}..{max_x:.1}, Y {min_y:.1}..{max_y:.1}, outside the bed \
             (X {:.0}..{:.0}, Y {:.0}..{:.0}); move the objects onto the plate",
            bx.0, bx.1, by.0, by.1
        )
    })
}

/// Parses PrusaSlicer durations such as `1d 2h 3m 4s` or `13m 50s`.
pub fn parse_duration(text: &str) -> Option<u64> {
    let mut total = 0u64;
    let mut any = false;
    for part in text.split_whitespace() {
        let (num, unit) = part.split_at(part.find(|c: char| !c.is_ascii_digit())?);
        let n: u64 = num.parse().ok()?;
        total += n * match unit {
            "d" => 86_400,
            "h" => 3_600,
            "m" => 60,
            "s" => 1,
            _ => return None,
        };
        any = true;
    }
    any.then_some(total)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn durations() {
        assert_eq!(parse_duration("13m 50s"), Some(830));
        assert_eq!(parse_duration("1d 2h 3m 4s"), Some(93_784));
        assert_eq!(parse_duration("soon"), None);
    }

    #[test]
    fn reads_footer_comments() {
        let mut s = GcodeStats::default();
        for l in [
            ";LAYER_CHANGE",
            ";Z:0.2",
            ";LAYER_CHANGE",
            ";Z:0.4",
            "G1 X1 Y1 E0.1",
            "; filament used [mm] = 1494.16",
            "; filament used [cm3] = 3.59",
            "; total filament used [g] = 4.45",
            "; estimated printing time (normal mode) = 13m 50s",
        ] {
            apply_line(&mut s, l);
        }
        assert_eq!(s.layers, 2);
        assert_eq!(s.max_z, 0.4);
        assert_eq!(s.estimated_seconds, Some(830));
        assert_eq!(s.filament_mm, Some(1494.16));
        assert_eq!(s.filament_g, Some(4.45));
    }

    fn run(lines: &[&str]) -> GcodeStats {
        let (mut s, mut m) = (GcodeStats::default(), Machine::default());
        for l in lines {
            apply_line(&mut s, l);
            apply_move(&mut s, &mut m, l);
        }
        s
    }

    #[test]
    fn extents_ignore_travel_and_purge_lines() {
        let s = run(&[
            "G90",
            "M83",
            "G1 X5 Y20",
            "G1 X5 Y200 E15 ; purge before the first layer",
            ";LAYER_CHANGE",
            ";Z:0.2",
            "G1 X100 Y100",
            "G1 X120 Y100 E1.0",
            "G1 X120 Y110 E0.5",
            "G1 X10 Y10 E-0.8 ; retract while travelling",
            "G91",
            "G1 Z5",
            "G90",
        ]);
        assert_eq!(s.extents, Some([100.0, 100.0, 120.0, 110.0]));
        let bed = Some("0x0,220x0,220x220,0x220");
        assert_eq!(check_fits(&s, bed, Some("250")), None);
        assert!(check_fits(&s, Some("0x0,110x0,110x110,0x110"), None).is_some());
    }

    #[test]
    fn absolute_extrusion() {
        let s = run(&[
            "M82",
            ";LAYER_CHANGE",
            "G1 X1 Y1",
            "G1 X1.5 Y1 E1",
            "G1 X2 Y1 E2",
            "G92 E0",
            "G1 X9 Y9 E0",
        ]);
        assert_eq!(s.extents, Some([1.0, 1.0, 2.0, 1.0]));
    }
}
