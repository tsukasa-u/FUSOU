use tauri::image::Image;

const SIZE: u32 = 32;

const SLATE: [u8; 3] = [110, 122, 138];
const BRAND: [u8; 3] = [118, 177, 66];
const BLUE: [u8; 3] = [59, 130, 246];
const AMBER: [u8; 3] = [217, 119, 6];
const RED: [u8; 3] = [220, 38, 38];

struct Canvas {
    rgba: Vec<u8>,
}

impl Canvas {
    fn new() -> Self {
        Self {
            rgba: vec![0u8; (SIZE * SIZE * 4) as usize],
        }
    }

    fn blend_pixel(&mut self, x: u32, y: u32, color: [u8; 3], alpha: f32) {
        if x >= SIZE || y >= SIZE || alpha <= 0.0 {
            return;
        }
        let a = alpha.clamp(0.0, 1.0);
        let idx = ((y * SIZE + x) * 4) as usize;
        let dst_a = f32::from(self.rgba[idx + 3]) / 255.0;
        let out_a = dst_a.mul_add(1.0 - a, a);
        if out_a <= 0.0 {
            return;
        }
        for (c, &src_u8) in color.iter().enumerate() {
            let src_c = f32::from(src_u8) / 255.0;
            let dst_c = f32::from(self.rgba[idx + c]) / 255.0;
            let out_c = src_c.mul_add(a, dst_c * dst_a * (1.0 - a)) / out_a;
            self.rgba[idx + c] = (out_c * 255.0).round().clamp(0.0, 255.0) as u8;
        }
        self.rgba[idx + 3] = (out_a * 255.0).round().clamp(0.0, 255.0) as u8;
    }

    fn draw_sdf<F: Fn(f32, f32) -> f32>(&mut self, color: [u8; 3], sdf: F) {
        for y in 0..SIZE {
            let py = y as f32 + 0.5;
            for x in 0..SIZE {
                let px = x as f32 + 0.5;
                let d = sdf(px, py);
                let cov = (0.75 - d).clamp(0.0, 1.0);
                if cov > 0.0 {
                    self.blend_pixel(x, y, color, cov);
                }
            }
        }
    }

    fn stroke_line(&mut self, x0: f32, y0: f32, x1: f32, y1: f32, half_w: f32, color: [u8; 3]) {
        self.draw_sdf(color, |px, py| sd_segment(px, py, x0, y0, x1, y1) - half_w);
    }

    #[allow(clippy::too_many_arguments)]
    fn stroke_round_rect(
        &mut self,
        cx: f32,
        cy: f32,
        hx: f32,
        hy: f32,
        r: f32,
        half_w: f32,
        color: [u8; 3],
    ) {
        self.draw_sdf(color, |px, py| {
            sd_round_box(px - cx, py - cy, hx, hy, r).abs() - half_w
        });
    }

    fn fill_circle(&mut self, cx: f32, cy: f32, r: f32, color: [u8; 3]) {
        self.draw_sdf(color, |px, py| ((px - cx).hypot(py - cy)) - r);
    }

    fn stroke_circle(&mut self, cx: f32, cy: f32, r: f32, half_w: f32, color: [u8; 3]) {
        self.draw_sdf(color, |px, py| ((px - cx).hypot(py - cy) - r).abs() - half_w);
    }

    #[allow(clippy::too_many_arguments)]
    fn stroke_arc(
        &mut self,
        cx: f32,
        cy: f32,
        r: f32,
        start_deg: f32,
        end_deg: f32,
        half_w: f32,
        color: [u8; 3],
    ) {
        let steps = 28;
        let start = start_deg.to_radians();
        let end = end_deg.to_radians();
        let mut prev_x = r.mul_add(start.cos(), cx);
        let mut prev_y = r.mul_add(start.sin(), cy);
        for i in 1..=steps {
            let t = i as f32 / steps as f32;
            let ang = (end - start).mul_add(t, start);
            let nx = r.mul_add(ang.cos(), cx);
            let ny = r.mul_add(ang.sin(), cy);
            self.stroke_line(prev_x, prev_y, nx, ny, half_w, color);
            prev_x = nx;
            prev_y = ny;
        }
    }

    fn into_image(self) -> Image<'static> {
        Image::new_owned(self.rgba, SIZE, SIZE)
    }
}

fn sd_segment(px: f32, py: f32, ax: f32, ay: f32, bx: f32, by: f32) -> f32 {
    let pax = px - ax;
    let pay = py - ay;
    let bax = bx - ax;
    let bay = by - ay;
    let denom = bax.mul_add(bax, bay * bay);
    let h = if denom > 0.0 {
        (pax.mul_add(bax, pay * bay) / denom).clamp(0.0, 1.0)
    } else {
        0.0
    };
    bax.mul_add(-h, pax).hypot(bay.mul_add(-h, pay))
}

fn sd_round_box(px: f32, py: f32, bx: f32, by: f32, r: f32) -> f32 {
    let qx = px.abs() - bx + r;
    let qy = py.abs() - by + r;
    qx.max(0.0).hypot(qy.max(0.0)) + qx.max(qy).min(0.0) - r
}

/// Main window icon
pub fn window() -> Image<'static> {
    let mut c = Canvas::new();
    c.stroke_round_rect(16.0, 16.0, 11.0, 9.0, 2.5, 1.3, SLATE);
    c.stroke_line(5.5, 12.0, 26.5, 12.0, 1.1, SLATE);
    c.fill_circle(9.0, 9.5, 1.1, SLATE);
    c.fill_circle(12.5, 9.5, 1.1, SLATE);
    c.into_image()
}

/// Game / external WebView monitor icon
pub fn game_monitor() -> Image<'static> {
    let mut c = Canvas::new();
    c.stroke_round_rect(16.0, 13.5, 11.0, 8.0, 2.2, 1.3, BRAND);
    c.stroke_line(16.0, 21.8, 16.0, 26.5, 1.3, BRAND);
    c.stroke_line(11.0, 26.5, 21.0, 26.5, 1.3, BRAND);
    // Play triangle inside
    c.stroke_line(13.8, 10.5, 19.2, 13.5, 1.2, BRAND);
    c.stroke_line(19.2, 13.5, 13.8, 16.5, 1.2, BRAND);
    c.stroke_line(13.8, 16.5, 13.8, 10.5, 1.2, BRAND);
    c.into_image()
}

/// Launch page icon (play circle)
pub fn launch() -> Image<'static> {
    let mut c = Canvas::new();
    c.stroke_circle(16.0, 16.0, 10.5, 1.3, SLATE);
    c.stroke_line(13.5, 11.5, 20.5, 16.0, 1.3, SLATE);
    c.stroke_line(20.5, 16.0, 13.5, 20.5, 1.3, SLATE);
    c.stroke_line(13.5, 20.5, 13.5, 11.5, 1.3, SLATE);
    c.into_image()
}

/// Setup wizard icon (sparkles)
pub fn wizard() -> Image<'static> {
    let mut c = Canvas::new();
    // Main 4-point star
    c.stroke_line(14.5, 5.5, 14.5, 24.5, 1.3, BRAND);
    c.stroke_line(5.0, 15.0, 24.0, 15.0, 1.3, BRAND);
    c.fill_circle(14.5, 15.0, 3.0, BRAND);
    // Small secondary sparkle
    c.stroke_line(24.0, 7.5, 24.0, 12.5, 1.0, BRAND);
    c.stroke_line(21.5, 10.0, 26.5, 10.0, 1.0, BRAND);
    c.stroke_line(23.5, 21.0, 23.5, 25.0, 1.0, BRAND);
    c.stroke_line(21.5, 23.0, 25.5, 23.0, 1.0, BRAND);
    c.into_image()
}

/// Link / chain icon for FUSOU-WEB account linking
pub fn link() -> Image<'static> {
    let mut c = Canvas::new();
    c.stroke_round_rect(11.0, 16.0, 5.5, 4.0, 3.5, 1.3, BRAND);
    c.stroke_round_rect(21.0, 16.0, 5.5, 4.0, 3.5, 1.3, BRAND);
    c.stroke_line(13.0, 16.0, 19.0, 16.0, 1.35, BRAND);
    c.into_image()
}

/// License / info circle icon
pub fn info() -> Image<'static> {
    let mut c = Canvas::new();
    c.stroke_circle(16.0, 16.0, 10.5, 1.3, SLATE);
    c.fill_circle(16.0, 11.0, 1.4, SLATE);
    c.stroke_line(16.0, 15.0, 16.0, 21.5, 1.35, SLATE);
    c.into_image()
}

/// Advanced header icon (sliders)
pub fn sliders() -> Image<'static> {
    let mut c = Canvas::new();
    c.stroke_line(6.5, 10.0, 25.5, 10.0, 1.2, SLATE);
    c.fill_circle(12.5, 10.0, 2.4, SLATE);
    c.stroke_line(6.5, 16.0, 25.5, 16.0, 1.2, SLATE);
    c.fill_circle(20.0, 16.0, 2.4, SLATE);
    c.stroke_line(6.5, 22.0, 25.5, 22.0, 1.2, SLATE);
    c.fill_circle(13.5, 22.0, 2.4, SLATE);
    c.into_image()
}

/// Config file icon
pub fn config_file() -> Image<'static> {
    let mut c = Canvas::new();
    c.stroke_round_rect(16.0, 16.0, 8.5, 10.5, 2.0, 1.3, SLATE);
    c.stroke_line(11.5, 11.5, 20.5, 11.5, 1.15, SLATE);
    c.stroke_line(11.5, 16.0, 20.5, 16.0, 1.15, SLATE);
    c.stroke_line(11.5, 20.5, 17.5, 20.5, 1.15, SLATE);
    c.into_image()
}

/// Log file icon
pub fn log_file() -> Image<'static> {
    let mut c = Canvas::new();
    c.stroke_round_rect(16.0, 16.0, 9.0, 10.0, 2.0, 1.3, SLATE);
    c.stroke_line(11.0, 12.0, 14.5, 15.0, 1.2, SLATE);
    c.stroke_line(14.5, 15.0, 11.0, 18.0, 1.2, SLATE);
    c.stroke_line(16.5, 18.5, 21.5, 18.5, 1.2, SLATE);
    c.into_image()
}

/// Refresh / force repaint icon
pub fn refresh() -> Image<'static> {
    let mut c = Canvas::new();
    c.stroke_arc(16.0, 16.0, 9.5, -50.0, 265.0, 1.35, BLUE);
    // Arrowhead
    c.stroke_line(22.0, 8.0, 25.5, 11.5, 1.3, BLUE);
    c.stroke_line(25.5, 11.5, 20.5, 12.5, 1.3, BLUE);
    c.into_image()
}

/// Screenshot camera icon
pub fn camera() -> Image<'static> {
    let mut c = Canvas::new();
    c.stroke_round_rect(16.0, 17.5, 10.5, 7.5, 2.2, 1.3, SLATE);
    c.stroke_line(11.5, 10.0, 13.5, 7.5, 1.2, SLATE);
    c.stroke_line(13.5, 7.5, 18.5, 7.5, 1.2, SLATE);
    c.stroke_line(18.5, 7.5, 20.5, 10.0, 1.2, SLATE);
    c.stroke_circle(16.0, 17.5, 3.6, 1.25, SLATE);
    c.into_image()
}

/// Cloud sync icon
pub fn sync_cloud() -> Image<'static> {
    let mut c = Canvas::new();
    c.stroke_arc(16.0, 16.0, 9.0, -145.0, 15.0, 1.3, BLUE);
    c.stroke_line(24.5, 13.5, 24.8, 18.2, 1.2, BLUE);
    c.stroke_line(24.8, 18.2, 20.5, 17.0, 1.2, BLUE);
    c.stroke_arc(16.0, 16.0, 9.0, 35.0, 195.0, 1.3, BLUE);
    c.stroke_line(7.5, 18.5, 7.2, 13.8, 1.2, BLUE);
    c.stroke_line(7.2, 13.8, 11.5, 15.0, 1.2, BLUE);
    c.into_image()
}

/// Integrate / merge layers icon
pub fn layers() -> Image<'static> {
    let mut c = Canvas::new();
    // Top diamond
    c.stroke_line(16.0, 7.0, 25.5, 12.0, 1.25, BLUE);
    c.stroke_line(25.5, 12.0, 16.0, 17.0, 1.25, BLUE);
    c.stroke_line(16.0, 17.0, 6.5, 12.0, 1.25, BLUE);
    c.stroke_line(6.5, 12.0, 16.0, 7.0, 1.25, BLUE);
    // Lower chevrons
    c.stroke_line(6.5, 17.0, 16.0, 22.0, 1.25, BLUE);
    c.stroke_line(16.0, 22.0, 25.5, 17.0, 1.25, BLUE);
    c.stroke_line(6.5, 21.5, 16.0, 26.5, 1.25, BLUE);
    c.stroke_line(16.0, 26.5, 25.5, 21.5, 1.25, BLUE);
    c.into_image()
}

/// Check update / download icon
pub fn update() -> Image<'static> {
    let mut c = Canvas::new();
    c.stroke_line(16.0, 6.5, 16.0, 20.5, 1.35, BRAND);
    c.stroke_line(11.0, 15.8, 16.0, 20.8, 1.35, BRAND);
    c.stroke_line(21.0, 15.8, 16.0, 20.8, 1.35, BRAND);
    c.stroke_line(7.5, 24.5, 24.5, 24.5, 1.35, BRAND);
    c.into_image()
}

/// Session health / shield check icon
pub fn shield_check() -> Image<'static> {
    let mut c = Canvas::new();
    c.stroke_line(16.0, 5.5, 24.5, 9.0, 1.3, BRAND);
    c.stroke_line(24.5, 9.0, 24.0, 17.5, 1.3, BRAND);
    c.stroke_line(24.0, 17.5, 16.0, 26.0, 1.3, BRAND);
    c.stroke_line(16.0, 26.0, 8.0, 17.5, 1.3, BRAND);
    c.stroke_line(8.0, 17.5, 7.5, 9.0, 1.3, BRAND);
    c.stroke_line(7.5, 9.0, 16.0, 5.5, 1.3, BRAND);
    // Checkmark
    c.stroke_line(12.2, 16.0, 15.0, 18.8, 1.3, BRAND);
    c.stroke_line(15.0, 18.8, 20.2, 13.0, 1.3, BRAND);
    c.into_image()
}

/// Sign out icon
pub fn sign_out() -> Image<'static> {
    let mut c = Canvas::new();
    c.stroke_line(15.0, 7.5, 8.0, 7.5, 1.3, AMBER);
    c.stroke_line(8.0, 7.5, 8.0, 24.5, 1.3, AMBER);
    c.stroke_line(8.0, 24.5, 15.0, 24.5, 1.3, AMBER);
    c.stroke_line(13.5, 16.0, 24.5, 16.0, 1.3, AMBER);
    c.stroke_line(20.5, 11.8, 24.8, 16.0, 1.3, AMBER);
    c.stroke_line(20.5, 20.2, 24.8, 16.0, 1.3, AMBER);
    c.into_image()
}

/// Danger warning triangle icon
pub fn warning() -> Image<'static> {
    let mut c = Canvas::new();
    c.stroke_line(16.0, 6.0, 26.0, 24.5, 1.3, RED);
    c.stroke_line(26.0, 24.5, 6.0, 24.5, 1.3, RED);
    c.stroke_line(6.0, 24.5, 16.0, 6.0, 1.3, RED);
    c.stroke_line(16.0, 12.5, 16.0, 18.0, 1.35, RED);
    c.fill_circle(16.0, 21.2, 1.3, RED);
    c.into_image()
}

/// Stop / shutdown icon
pub fn stop() -> Image<'static> {
    let mut c = Canvas::new();
    c.stroke_circle(16.0, 16.0, 10.0, 1.3, RED);
    c.stroke_round_rect(16.0, 16.0, 3.8, 3.8, 0.8, 1.3, RED);
    c.into_image()
}

/// Trash / delete icon
pub fn trash() -> Image<'static> {
    let mut c = Canvas::new();
    c.stroke_line(7.5, 10.0, 24.5, 10.0, 1.3, RED);
    c.stroke_line(13.0, 7.0, 19.0, 7.0, 1.3, RED);
    c.stroke_line(10.0, 10.0, 11.2, 25.0, 1.3, RED);
    c.stroke_line(11.2, 25.0, 20.8, 25.0, 1.3, RED);
    c.stroke_line(20.8, 25.0, 22.0, 10.0, 1.3, RED);
    c.stroke_line(14.0, 14.0, 14.0, 21.5, 1.15, RED);
    c.stroke_line(18.0, 14.0, 18.0, 21.5, 1.15, RED);
    c.into_image()
}

/// Debug terminal icon (dev only)
#[cfg(dev)]
pub fn debug_bug() -> Image<'static> {
    let mut c = Canvas::new();
    c.stroke_round_rect(16.0, 16.0, 10.0, 8.5, 2.2, 1.3, AMBER);
    c.stroke_line(10.5, 13.0, 14.5, 16.0, 1.3, AMBER);
    c.stroke_line(14.5, 16.0, 10.5, 19.0, 1.3, AMBER);
    c.stroke_line(16.5, 19.0, 21.5, 19.0, 1.3, AMBER);
    c.into_image()
}

/// Restart icon
pub fn restart() -> Image<'static> {
    let mut c = Canvas::new();
    c.stroke_arc(16.0, 16.0, 9.5, -50.0, 265.0, 1.35, AMBER);
    c.stroke_line(22.0, 8.0, 25.5, 11.5, 1.3, AMBER);
    c.stroke_line(25.5, 11.5, 20.5, 12.5, 1.3, AMBER);
    c.into_image()
}

/// Quit / power icon
pub fn power() -> Image<'static> {
    let mut c = Canvas::new();
    c.stroke_arc(16.0, 16.5, 9.0, -55.0, 235.0, 1.35, RED);
    c.stroke_line(16.0, 6.0, 16.0, 15.5, 1.4, RED);
    c.into_image()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_tray_icons_have_expected_size_and_non_empty_pixels() {
        let icons = [
            window(),
            game_monitor(),
            launch(),
            wizard(),
            link(),
            info(),
            sliders(),
            config_file(),
            log_file(),
            refresh(),
            camera(),
            sync_cloud(),
            layers(),
            update(),
            shield_check(),
            sign_out(),
            warning(),
            stop(),
            trash(),
            restart(),
            power(),
        ];
        for icon in icons {
            assert_eq!(icon.width(), SIZE);
            assert_eq!(icon.height(), SIZE);
            assert_eq!(icon.rgba().len(), (SIZE * SIZE * 4) as usize);
            assert!(icon.rgba().iter().skip(3).step_by(4).any(|&a| a > 0));
        }
    }
}
