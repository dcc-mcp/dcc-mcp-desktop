//! Same JPEG and framing code as Windows, with precomputed pixels instead of a HWND.
use super::*;
use base64::Engine as _;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::sync::mpsc;

const SOURCE: (usize, usize) = (1920, 1080);

fn fixture((w, h): (usize, usize), detail: bool, phase: usize) -> Vec<u8> {
    let mut rgba = Vec::with_capacity(w * h * 4);
    let mut seed = 0x7142_90abu32;
    for y in 0..h {
        for x in 0..w {
            let x = x + phase * 17;
            let line = x % 53 < 2 || y % 47 < 2 || (x + 2 * y) % 173 < 3;
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            let noise = if detail { (seed >> 25) as u8 } else { 0 };
            let shade = if line {
                96
            } else {
                (x % 97 + y % 113) as u8 / 3
            };
            rgba.extend_from_slice(&[shade + noise, shade + noise / 2 + 16, 120 + noise, 255]);
        }
    }
    rgba
}

// Supply the same nearest-neighbour scene to each path. A GDI fixture starts at the
// top-down DIB, after StretchBlt. Neither PrintWindow nor the display DC is called.
fn dib(rgba: &[u8], size: (usize, usize), stride: usize) -> Vec<u8> {
    let mut rgb = Vec::new();
    jpeg::from_rgba(rgba, SOURCE, size, &mut rgb);
    let mut bgr = vec![0; size.1 * stride];
    for (pixels, row) in rgb
        .chunks_exact(3 * size.0)
        .zip(bgr.chunks_exact_mut(stride))
    {
        for (src, dst) in pixels
            .as_chunks::<3>()
            .0
            .iter()
            .zip(row.as_chunks_mut::<3>().0)
        {
            *dst = [src[2], src[1], src[0]];
        }
    }
    bgr
}

// The production client probes for disconnects on the HTTP request half. An anonymous
// one-way pipe has no request half. All payload writes still use Client's write path.
struct Pipe(io::PipeWriter);

impl Read for Pipe {
    fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
        Err(io::ErrorKind::WouldBlock.into())
    }
}

impl Write for Pipe {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0.write(bytes)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.0.flush()
    }
}

fn receive(source: &mut impl BufRead, fallback: bool, origin: Instant) -> Decoded {
    let (jpeg, payload_bytes, received) = if fallback {
        let mut length = [0; 4];
        source.read_exact(&mut length).unwrap();
        let mut json = vec![0; u32::from_le_bytes(length) as usize];
        source.read_exact(&mut json).unwrap();
        let payload: serde_json::Value = serde_json::from_slice(&json).unwrap();
        let url = payload["frameUrl"].as_str().unwrap();
        let encoded = url.strip_prefix("data:image/jpeg;base64,").unwrap();
        let received = origin.elapsed();
        let jpeg = base64::engine::general_purpose::STANDARD
            .decode(encoded)
            .unwrap();
        (jpeg, url.len(), received)
    } else {
        let mut header = String::new();
        for _ in 0..4 {
            assert!(source.read_line(&mut header).unwrap() > 0);
        }
        let size: usize = header
            .strip_prefix("--dccframe\r\nContent-Type: image/jpeg\r\nContent-Length: ")
            .and_then(|s| s.strip_suffix("\r\n\r\n"))
            .unwrap()
            .parse()
            .unwrap();
        let mut jpeg = vec![0; size];
        source.read_exact(&mut jpeg).unwrap();
        let mut trailer = [0; 2];
        source.read_exact(&mut trailer).unwrap();
        assert_eq!(&trailer, b"\r\n");
        (jpeg, header.len() + size + 2, origin.elapsed())
    };
    let image = image::load_from_memory_with_format(&jpeg, image::ImageFormat::Jpeg).unwrap();
    std::hint::black_box(image.as_bytes());
    Decoded {
        received_ms: ms(received),
        decoded_ms: ms(origin.elapsed()),
        width: image.width(),
        height: image.height(),
        jpeg_bytes: jpeg.len(),
        payload_bytes,
    }
}

// One warm, same-process 32-bpp copy is a reference cost only. Run it after all
// sender/reader samples so it cannot consume their CPU or change their cache state.
fn copy_reference(case: &Case, size: (usize, usize)) -> Vec<f64> {
    let source = fixture(size, case.fixture == "detail", 0);
    let mut destination = vec![0; source.len()];
    let mut samples = Vec::with_capacity(case.samples);
    for i in 0..case.count() {
        let start = Instant::now();
        destination.copy_from_slice(std::hint::black_box(&source));
        std::hint::black_box(&destination);
        let elapsed = ms(start.elapsed());
        if i >= case.warmup {
            samples.push(elapsed);
        }
    }
    samples
}

pub(super) fn measure(case: &Case) {
    let size = jpeg::dimensions(SOURCE.0, SOURCE.1, case.width.clamp(320, 1440) as usize);
    let stride = (3 * size.0 + 3) & !3;
    let wgc = case.path == "wgc";
    let fallback = case.path == "frame";
    let pixels = [0, 1].map(|phase| {
        let rgba = fixture(SOURCE, case.fixture == "detail", phase);
        if wgc {
            rgba
        } else {
            dib(&rgba, size, stride)
        }
    });
    let mut slot = WgcFrameSlot::default();
    let mut rgb = Vec::new();
    let mut encoded = Vec::with_capacity(64 * 1024);
    let mut writer = Vec::with_capacity(64 * 1024);
    let (read, write) = io::pipe().unwrap();
    let mut stream = mjpeg_client::Client::new(Pipe(write));
    let (tx, rx) = mpsc::sync_channel(1);
    let mut native = Vec::with_capacity(case.count());
    let mut frames = Vec::with_capacity(case.count());
    let origin = Instant::now();
    let budget = Duration::from_secs_f64(1.0 / case.fps as f64);
    let count = case.count();
    let consumer = std::thread::spawn(move || {
        let mut source = BufReader::new(read);
        for _ in 0..count {
            tx.send(receive(&mut source, fallback, origin)).unwrap();
        }
    });
    for index in 0..count {
        let start = Instant::now();
        let input = &pixels[index % pixels.len()];
        if wgc {
            jpeg::from_rgba(input, SOURCE, size, &mut rgb);
        } else {
            if fallback {
                rgb = Vec::with_capacity(size.0 * size.1 * 3);
            }
            jpeg::from_bgr(input, size.0, stride, &mut rgb);
        }
        let ready = Instant::now();
        if fallback {
            encoded = Vec::with_capacity(48 * 1024);
        }
        let (w, h) = (size.0 as u32, size.1 as u32);
        jpeg::encode(&rgb, w, h, case.quality(), &mut encoded).unwrap();
        let backend = if wgc {
            "wgc"
        } else if fallback {
            "frame"
        } else {
            "gdi"
        };
        let sample = Sample::new(backend, start, ready, encoded.len());
        let bytes = if wgc {
            slot.publish(&mut encoded);
            assert_eq!(slot.read_into(&mut writer), FrameRead::Ready);
            &writer
        } else {
            &encoded
        };
        native.push(sample.sending(origin, &[]));
        assert!(stream.begin_frame(Instant::now()));
        if fallback {
            let json = serde_json::to_vec(&DccLiveFramePayload {
                ok: true,
                dcc: "fixture".into(),
                live_window_found: true,
                iconic: Some(false),
                source: "win32_dwm".into(),
                window_title: Some("Fixture".into()),
                pid: Some(1),
                width: Some(w),
                height: Some(h),
                frame_ms: Some(0),
                frame_url: Some(jpeg::data_url(bytes)),
            })
            .unwrap();
            stream
                .write_all(&(json.len() as u32).to_le_bytes())
                .unwrap();
            stream.write_all(&json).unwrap();
        } else {
            jpeg::write_part(&mut stream, bytes).unwrap();
        }
        let decoded = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!((decoded.width, decoded.height), (w, h));
        assert_eq!(decoded.jpeg_bytes, bytes.len());
        frames.push(decoded);
        if index + 1 != count {
            std::thread::sleep(budget.saturating_sub(start.elapsed()));
        }
    }
    consumer.join().unwrap();
    emit(
        case,
        &native,
        &Reader {
            clock_error_ms: 0.0,
            frames,
        },
        &copy_reference(case, size),
    );
}
