//! Pixel conversion and wire formats shared by the capture paths and their benchmark.
use base64::Engine as _;
use image::{codecs::jpeg::JpegEncoder, ColorType, ImageResult};

use super::mjpeg_client::Client;

pub(super) fn stream_quality(width: i32) -> u8 {
    if width <= 680 {
        70
    } else {
        78
    }
}

pub(super) fn dimensions(width: usize, height: usize, limit: usize) -> (usize, usize) {
    if width <= limit {
        return (width, height);
    }
    let scale = limit as f64 / width as f64;
    (limit, (height as f64 * scale).round().max(1.0) as usize)
}

pub(super) fn from_rgba(
    rgba: &[u8],
    (src_w, src_h): (usize, usize),
    (dst_w, dst_h): (usize, usize),
    rgb: &mut Vec<u8>,
) {
    rgb.clear();
    rgb.reserve(dst_w * dst_h * 3);
    for dy in 0..dst_h {
        let sy = (dy * src_h) / dst_h;
        let row_off = sy * src_w * 4;
        for dx in 0..dst_w {
            let sx = (dx * src_w) / dst_w;
            let idx = row_off + sx * 4;
            rgb.push(rgba[idx]);
            rgb.push(rgba[idx + 1]);
            rgb.push(rgba[idx + 2]);
        }
    }
}

pub(super) fn from_bgr(bgr: &[u8], width: usize, stride: usize, rgb: &mut Vec<u8>) {
    rgb.clear();
    rgb.reserve(width * (bgr.len() / stride) * 3);
    for row in bgr.chunks_exact(stride) {
        for &[b, g, r] in row[..width * 3].as_chunks::<3>().0 {
            rgb.push(r);
            rgb.push(g);
            rgb.push(b);
        }
    }
}

pub(super) fn encode(
    rgb: &[u8],
    width: u32,
    height: u32,
    quality: u8,
    jpeg: &mut Vec<u8>,
) -> ImageResult<()> {
    jpeg.clear();
    JpegEncoder::new_with_quality(jpeg, quality).encode(rgb, width, height, ColorType::Rgb8.into())
}

pub(super) fn data_url(bytes: &[u8]) -> String {
    let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
    format!("data:image/jpeg;base64,{b64}")
}

pub(super) fn write_part<S: std::io::Read + std::io::Write>(
    stream: &mut Client<S>,
    jpeg: &[u8],
) -> std::io::Result<()> {
    let header = format!(
        "--dccframe\r\nContent-Type: image/jpeg\r\nContent-Length: {}\r\n\r\n",
        jpeg.len()
    );
    stream.write_all(header.as_bytes())?;
    stream.write_all(jpeg)?;
    stream.write_all(b"\r\n")
}

#[test]
fn padded_and_rgba_fixtures_produce_identical_pixels_and_wire_bytes() {
    assert_eq!(dimensions(1920, 1080, 1080), (1080, 608));
    assert_eq!(dimensions(3, 2, 320), (3, 2));
    assert_eq!(dimensions(1024, 1, 320), (320, 1));
    assert_eq!((stream_quality(680), stream_quality(681)), (70, 78));
    let mut rgb = Vec::new();
    let data = [1, 2, 3, 0, 4, 5, 6, 0, 7, 8, 9, 0, 10, 11, 12, 0];
    from_rgba(&data, (2, 2), (1, 2), &mut rgb);
    assert_eq!(rgb, [1, 2, 3, 7, 8, 9]);
    from_bgr(&[3, 2, 1, 255, 9, 8, 7, 255], 1, 4, &mut rgb);
    assert_eq!(rgb, [1, 2, 3, 7, 8, 9]);
    let mut encoded = vec![255; 2048];
    encode(&rgb, 1, 2, 78, &mut encoded).unwrap();
    let mut expected = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut expected, 78)
        .encode(&rgb, 1, 2, image::ColorType::Rgb8.into())
        .unwrap();
    assert_eq!(encoded, expected);
    assert_eq!(data_url(&[1, 2, 3, 4]), "data:image/jpeg;base64,AQIDBA==");
    let mut io = std::io::Cursor::new(Vec::new());
    write_part(&mut Client::new(&mut io), &[1, 2, 3]).unwrap();
    assert_eq!(
        io.into_inner(),
        b"--dccframe\r\nContent-Type: image/jpeg\r\nContent-Length: 3\r\n\r\n\x01\x02\x03\r\n"
    );
}
