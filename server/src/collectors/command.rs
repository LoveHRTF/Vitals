//! Runs an external command with a timeout. It blocks until the command exits or times out, so call it
//! only from a background thread. stdout is read while waiting: otherwise a large output fills the pipe
//! and the child can never exit.
use std::io::{self, Read};
use std::process::{Command, Output, Stdio};
use std::time::{Duration, Instant};

pub(super) fn run(program: &str, args: &[&str], timeout: Duration) -> io::Result<Output> {
    let mut child = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let start = Instant::now();
    let mut pipe = child.stdout.take().unwrap();
    std::thread::scope(|scope| {
        let mut stdout = Vec::new();
        let reader = scope.spawn(move || {
            pipe.read_to_end(&mut stdout)?;
            io::Result::Ok(stdout)
        });
        loop {
            let err = match child.try_wait() {
                Ok(Some(status)) => {
                    return Ok(Output {
                        status,
                        stdout: reader
                            .join()
                            .map_err(|_| io::Error::other("stdout reader failed"))??,
                        stderr: Vec::new(),
                    });
                }
                Ok(None) if start.elapsed() < timeout => {
                    std::thread::sleep(Duration::from_millis(20));
                    continue;
                }
                Ok(None) => io::Error::new(io::ErrorKind::TimedOut, program.to_owned()),
                Err(err) => err,
            };
            let _ = child.kill();
            let _ = child.wait();
            return Err(err);
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn terminates_slow_command() {
        let start = Instant::now();
        let err = run("/bin/sleep", &["5"], Duration::from_millis(50)).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::TimedOut);
        assert!(start.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn drains_large_stdout_and_preserves_exit_status() {
        let out = run(
            "/bin/sh",
            &["-c", "head -c 1048576 /dev/zero; exit 4"],
            Duration::from_secs(3),
        )
        .unwrap();
        assert_eq!(out.stdout.len(), 1048576);
        assert_eq!(out.status.code(), Some(4));
    }
}
