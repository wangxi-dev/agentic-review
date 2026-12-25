use crate::repository::Result;
use std::{
    io::{self, BufRead, Write},
    sync::mpsc,
    time::Duration,
};

pub fn enabled() -> bool {
    std::env::args_os().nth(2).as_deref() == Some(std::ffi::OsStr::new("--feedback-stdio"))
}

type FeedbackRequest = (String, mpsc::Sender<bool>);

// A single worker keeps acknowledgements ordered. Never reconnect a stale window
// to another session, or reuse the pipe after an ambiguous timeout.
#[derive(Default)]
pub struct Feedback(std::sync::Mutex<Option<mpsc::Sender<FeedbackRequest>>>);

impl Feedback {
    pub fn connect() -> Self {
        if !enabled() {
            return Self::default();
        }
        let (tx, rx) = mpsc::channel::<FeedbackRequest>();
        std::thread::spawn(move || {
            for (markdown, reply) in rx {
                let result = exchange(&markdown, io::stdin().lock(), io::stdout().lock());
                if reply.send(matches!(result, Ok(true))).is_err() || result.is_err() {
                    break;
                }
            }
        });
        Self(std::sync::Mutex::new(Some(tx)))
    }

    pub fn send(&self, markdown: String) -> Result<()> {
        let mut pipe = self.0.lock().map_err(|e| e.to_string())?;
        let (tx, rx) = mpsc::channel();
        let disconnected = "Agent disconnected. Copy your comments or relaunch from the agent.";
        pipe.as_ref()
            .ok_or(disconnected)?
            .send((markdown, tx))
            .map_err(|_| disconnected)?;
        match rx.recv_timeout(Duration::from_secs(10)) {
            Ok(true) => Ok(()),
            Ok(false) => {
                Err("Agent did not acknowledge feedback. Check the session before retrying.".into())
            }
            Err(_) => {
                *pipe = None;
                Err(disconnected.into())
            }
        }
    }
}

fn exchange(markdown: &str, mut input: impl BufRead, mut output: impl Write) -> io::Result<bool> {
    let request = serde_json::json!({"type":"review.feedback.v1", "markdown":markdown});
    writeln!(output, "{request}")?;
    output.flush()?;
    let mut ack = String::new();
    input.read_line(&mut ack)?;
    Ok(ack == "ok\n")
}

#[test]
fn one_frame_requires_ack() {
    let mut frame = Vec::new();
    let review = "One\nTwo 📝";
    assert!(exchange(review, &b"ok\n"[..], &mut frame).unwrap());
    assert_eq!(frame.iter().filter(|&&b| b == b'\n').count(), 1);
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&frame).unwrap()["markdown"],
        review
    );
    assert!(!exchange(review, io::empty(), io::sink()).unwrap());
    assert!(!exchange(review, &b"error\n"[..], io::sink()).unwrap());
}
