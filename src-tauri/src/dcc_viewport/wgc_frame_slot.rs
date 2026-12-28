#[derive(Debug, PartialEq, Eq)]
pub(super) enum FrameRead {
    Starting,
    Unchanged,
    Ready,
}

// One encoder and one sender per capture session. None means WGC has not
// produced its first JPEG yet. An empty buffer means the sender is caught up.
#[derive(Default)]
pub(super) struct WgcFrameSlot {
    jpeg: Option<Vec<u8>>,
    // Overwrite the timing and JPEG together under the same session lock.
    #[cfg(all(windows, test))]
    pub(super) sample: Option<super::benchmark::Sample>,
}

impl WgcFrameSlot {
    pub(super) fn publish(&mut self, encoded: &mut Vec<u8>) {
        if encoded.is_empty() {
            return;
        }
        std::mem::swap(self.jpeg.get_or_insert_with(Vec::new), encoded);
        encoded.clear();
    }

    pub(super) fn read_into(&mut self, writer: &mut Vec<u8>) -> FrameRead {
        let Some(pending) = &mut self.jpeg else {
            return FrameRead::Starting;
        };
        if pending.is_empty() {
            return FrameRead::Unchanged;
        }
        writer.clear();
        std::mem::swap(pending, writer);
        FrameRead::Ready
    }
}

#[cfg(test)]
mod tests {
    use super::{FrameRead, WgcFrameSlot};

    #[test]
    fn hands_off_the_encoded_allocation_without_copying_its_bytes() {
        let mut slot = WgcFrameSlot::default();
        let mut encoded = vec![0x5a; 128 * 1024 + 1];
        let mut writer = Vec::with_capacity(64 * 1024);
        let allocation = encoded.as_ptr();
        slot.publish(&mut encoded);
        assert_eq!(slot.read_into(&mut writer), FrameRead::Ready);
        assert_eq!(writer.len(), 128 * 1024 + 1);
        assert!(writer.iter().all(|&x| x == 0x5a));
        assert_eq!(writer.as_ptr(), allocation, "full JPEG payload was copied");
    }

    #[test]
    fn startup_allows_fallback_but_a_quiet_stream_never_replays_a_frame() {
        let mut slot = WgcFrameSlot::default();
        let mut writer = vec![9; 77];
        assert_eq!(slot.read_into(&mut writer), FrameRead::Starting);
        slot.publish(&mut vec![1, 2, 3]);
        assert_eq!(slot.read_into(&mut writer), FrameRead::Ready);
        assert_eq!(writer, [1, 2, 3]);
        assert_eq!(slot.read_into(&mut writer), FrameRead::Unchanged);
        assert_eq!(slot.read_into(&mut writer), FrameRead::Unchanged);
    }

    #[test]
    fn latest_frame_wins_while_the_writer_owns_the_previous_frame() {
        let mut slot = WgcFrameSlot::default();
        let mut writer = Vec::new();
        slot.publish(&mut vec![1; 80]);
        assert_eq!(slot.read_into(&mut writer), FrameRead::Ready);
        slot.publish(&mut vec![2; 1024]);
        slot.publish(&mut vec![3; 17]);
        assert_eq!(writer, [1; 80]);
        assert_eq!(slot.read_into(&mut writer), FrameRead::Ready);
        assert_eq!(writer, [3; 17]);
        assert_eq!(slot.read_into(&mut writer), FrameRead::Unchanged);
    }

    #[test]
    fn independent_sessions_never_deliver_an_old_writers_bytes() {
        let mut first = WgcFrameSlot::default();
        let mut second = WgcFrameSlot::default();
        let mut writer = Vec::new();
        first.publish(&mut vec![1; 513]);
        second.publish(&mut vec![2; 29]);
        assert_eq!(first.read_into(&mut writer), FrameRead::Ready);
        assert_eq!(writer, [1; 513]);
        assert_eq!(second.read_into(&mut writer), FrameRead::Ready);
        assert_eq!(writer, [2; 29]);
        let mut replacement = WgcFrameSlot::default();
        assert_eq!(replacement.read_into(&mut writer), FrameRead::Starting);
        replacement.publish(&mut vec![4; 11]);
        assert_eq!(replacement.read_into(&mut writer), FrameRead::Ready);
        assert_eq!(writer, [4; 11]);
        assert_eq!(replacement.read_into(&mut writer), FrameRead::Unchanged);
    }

    #[test]
    fn slow_reader_keeps_the_in_flight_jpeg_and_then_gets_the_latest_frame() {
        use image::{codecs::jpeg::JpegEncoder, ColorType, ImageFormat};
        use std::io::{Read, Write};

        fn jpeg(level: u8) -> Vec<u8> {
            let mut bytes = Vec::new();
            JpegEncoder::new_with_quality(&mut bytes, 78)
                .encode(&[level; 16 * 16 * 3], 16, 16, ColorType::Rgb8.into())
                .unwrap();
            bytes
        }

        let mut slot = WgcFrameSlot::default();
        let mut writer = Vec::new();
        slot.publish(&mut jpeg(24));
        assert_eq!(slot.read_into(&mut writer), FrameRead::Ready);
        let (mut rx, mut tx) = std::io::pipe().unwrap();
        let mut received = vec![0; writer.len()];
        for offset in (0..writer.len()).step_by(64) {
            let end = (offset + 64).min(writer.len());
            tx.write_all(&writer[offset..end]).unwrap();
            if offset == 0 {
                // Two callbacks occur before the reader accepts the first fragment.
                slot.publish(&mut jpeg(112));
                slot.publish(&mut jpeg(224));
            }
            rx.read_exact(&mut received[offset..end]).unwrap();
        }
        assert_eq!(received, writer);
        assert_eq!(slot.read_into(&mut writer), FrameRead::Ready);
        for (bytes, expected) in [(&received, 24), (&writer, 224)] {
            let decoded = image::load_from_memory_with_format(bytes, ImageFormat::Jpeg).unwrap();
            assert!(decoded
                .to_rgb8()
                .as_raw()
                .iter()
                .all(|v| v.abs_diff(expected) <= 3));
        }
        assert_eq!(slot.read_into(&mut writer), FrameRead::Unchanged);
    }
}
