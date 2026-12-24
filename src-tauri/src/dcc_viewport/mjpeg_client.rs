//! Bounded I/O for an MJPEG connection after its initial request.
use std::io::{self, ErrorKind, Read, Write};
use std::time::{Duration, Instant};

const PROBE_INTERVAL: Duration = Duration::from_millis(250);
const WRITE_LIMIT: Duration = Duration::from_secs(2);
const RETRY_DELAY: Duration = Duration::from_millis(5);

pub(super) struct Client<S> {
    stream: S,
    next_probe: Option<Instant>,
    write_deadline: Option<Instant>,
}

impl<S: Read + Write> Client<S> {
    /// The caller must first put the stream in nonblocking mode.
    pub(super) fn new(stream: S) -> Self {
        Self {
            stream,
            next_probe: None,
            write_deadline: None,
        }
    }

    /// Probe even when a quiet source or missing target produces no writes.
    pub(super) fn begin_frame(&mut self, now: Instant) -> bool {
        self.write_deadline = None;
        if self.next_probe.is_some_and(|due| now < due) {
            return true;
        }
        self.next_probe = Some(now + PROBE_INTERVAL);
        // This is a one-request stream. Consume trailing request fragments
        // so buffered bytes cannot hide an EOF forever as they would with peek.
        match self.stream.read(&mut [0; 2048]) {
            Ok(n) => n != 0,
            Err(e) => matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::Interrupted),
        }
    }

    pub(super) fn write_all(&mut self, bytes: &[u8]) -> io::Result<()> {
        self.write_with(bytes, Instant::now, std::thread::sleep)
    }

    fn write_with(
        &mut self,
        mut bytes: &[u8],
        mut now: impl FnMut() -> Instant,
        mut wait: impl FnMut(Duration),
    ) -> io::Result<()> {
        // Start at the first write, after capture. Header, payload and trailer
        // share the same deadline, even if the reader makes partial progress.
        let deadline = *self
            .write_deadline
            .get_or_insert_with(|| now() + WRITE_LIMIT);
        while !bytes.is_empty() {
            let remaining = deadline.saturating_duration_since(now());
            if remaining.is_zero() {
                return Err(ErrorKind::TimedOut.into());
            }
            match self.stream.write(bytes) {
                Ok(0) => return Err(ErrorKind::WriteZero.into()),
                Ok(n) => bytes = &bytes[n..],
                Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::Interrupted) => {
                    wait(remaining.min(RETRY_DELAY));
                }
                Err(e) => return Err(e),
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{cell::Cell, collections::VecDeque};

    #[derive(Default)]
    struct FakeIo {
        reads: VecDeque<io::Result<usize>>,
        writes: VecDeque<io::Result<usize>>,
        sent: Vec<u8>,
    }

    impl Read for FakeIo {
        fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
            self.reads
                .pop_front()
                .unwrap_or(Err(ErrorKind::WouldBlock.into()))
        }
    }

    impl Write for FakeIo {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            let n = self.writes.pop_front().unwrap_or(Ok(buf.len()))?;
            self.sent.extend_from_slice(&buf[..n]);
            Ok(n)
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn a_local_preview_can_disconnect_without_another_frame() {
        use std::net::{Ipv4Addr, TcpListener, TcpStream};

        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let timeout = Duration::from_secs(3);
        let mut viewer =
            TcpStream::connect_timeout(&listener.local_addr().unwrap(), timeout).unwrap();
        let (socket, peer) = listener.accept().unwrap();
        assert_eq!(peer, viewer.local_addr().unwrap());
        socket.set_nonblocking(true).unwrap();
        viewer.set_read_timeout(Some(timeout)).unwrap();
        let mut client = Client::new(socket);
        assert!(client.begin_frame(Instant::now()));
        client.write_all(b"frame").unwrap();
        let mut bytes = [0; 5];
        viewer.read_exact(&mut bytes).unwrap();
        assert_eq!(&bytes, b"frame");
        drop(viewer);

        let start = Instant::now();
        while client.begin_frame(Instant::now()) {
            assert!(start.elapsed() < timeout, "quiet client never released");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn quiet_peer_survives_but_eof_after_request_tail_stops_the_loop() {
        let mut client = Client::new(FakeIo::default());
        let mut now = Instant::now();
        for _ in 0..120 {
            assert!(client.begin_frame(now));
            now += PROBE_INTERVAL;
        }
        client.stream.reads = [Ok(17), Ok(0)].into();
        assert!(client.begin_frame(now));
        assert!(client.begin_frame(now + PROBE_INTERVAL / 2));
        assert!(!client.begin_frame(now + PROBE_INTERVAL));
        assert!(client.stream.sent.is_empty());
    }

    #[test]
    fn interrupted_probe_is_transient_but_reset_is_terminal() {
        let mut client = Client::new(FakeIo::default());
        client.stream.reads = [
            Err(ErrorKind::Interrupted.into()),
            Err(ErrorKind::ConnectionReset.into()),
        ]
        .into();
        let now = Instant::now();
        assert!(client.begin_frame(now));
        assert!(!client.begin_frame(now + PROBE_INTERVAL));
    }

    #[test]
    fn backpressure_resumes_at_the_first_unsent_byte() {
        let mut client = Client::new(FakeIo::default());
        client.stream.writes = [Ok(2), Err(ErrorKind::WouldBlock.into()), Ok(1)].into();
        let now = Cell::new(Instant::now());
        client
            .write_with(b"abcdef", || now.get(), |d| now.set(now.get() + d))
            .unwrap();
        assert_eq!(client.stream.sent, b"abcdef");
        client
            .write_with(b"\r\n", || now.get(), |_| unreachable!())
            .unwrap();
        let later = now.get() + WRITE_LIMIT;
        assert!(client.begin_frame(later));
        client
            .write_with(b"next", || later, |_| unreachable!())
            .unwrap();
        assert_eq!(client.stream.sent, b"abcdef\r\nnext");
    }

    #[test]
    fn all_frame_parts_share_one_deadline_even_with_partial_progress() {
        let mut client = Client::new(FakeIo::default());
        let before_capture = Instant::now();
        assert!(client.begin_frame(before_capture));
        let t = before_capture + WRITE_LIMIT;
        client
            .write_with(b"head", || t, |_| unreachable!())
            .unwrap();
        let now = Cell::new(t + WRITE_LIMIT - Duration::from_millis(1));
        client.stream.writes = [Ok(1), Err(ErrorKind::WouldBlock.into())].into();
        let error = client
            .write_with(b"ab", || now.get(), |d| now.set(now.get() + d))
            .unwrap_err();
        assert_eq!(error.kind(), ErrorKind::TimedOut);
        assert_eq!(now.get(), t + WRITE_LIMIT);
        assert_eq!(client.stream.sent, b"heada");
    }

    #[test]
    fn zero_write_and_broken_pipe_do_not_retry() {
        let mut client = Client::new(FakeIo::default());
        client.stream.writes = [Ok(0), Err(ErrorKind::BrokenPipe.into())].into();
        assert_eq!(
            client.write_all(b"x").unwrap_err().kind(),
            ErrorKind::WriteZero
        );
        assert_eq!(
            client.write_all(b"x").unwrap_err().kind(),
            ErrorKind::BrokenPipe
        );
        assert!(client.stream.sent.is_empty());
    }
}
