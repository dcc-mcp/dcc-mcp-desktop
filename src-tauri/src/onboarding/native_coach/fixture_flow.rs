//! Debug-only rehearsal on DCC Buddy's own blank host. This module has no
//! target discovery, authorization, capture, dispatch or connection API.
use super::native_surface::{
    automatic::{Cue, MIN_VISIBLE},
    Placement, Rect,
};
use guidekit::runtime::{Course, Event, Input, Runtime};
use std::time::{Duration, Instant};

const LOOKUP: Duration = Duration::from_millis(1250);
const DISPLAY: Duration = Duration::from_millis(3300);
const HANDOFF: Duration = Duration::from_millis(3000);

#[derive(Clone, Copy, PartialEq, Debug)]
pub(super) enum State {
    Waiting,
    Looking,
    Painted,
    Private,
    Stopped,
}

impl State {
    pub(super) fn label(self) -> &'static str {
        match self {
            Self::Waiting => "空白测试宿主 · 等待激活，不连接任何账号",
            Self::Looking => "合成工作台 · 等待测试定位，气泡已主动收起",
            Self::Painted => "合成工作台 · 仅显示真实气泡，绝不执行点击",
            Self::Private => "模拟交接 · 箭头已撤下，停在人工步骤，连接未验证",
            Self::Stopped => "测试已停止",
        }
    }
}

pub(super) struct Flow {
    runtime: Runtime,
    pub state: State,
    began: Instant,
    since: Instant,
    host: Option<(Placement, Rect)>,
    bubble: Option<u64>,
}

impl Flow {
    pub(super) fn new(now: Instant) -> Result<Self, ()> {
        let mut course: Course = serde_json::from_str(super::super::COURSE).map_err(|_| ())?;
        course.id = "dcc-buddy.native-rehearsal".into();
        let runtime =
            Runtime::start(course, uuid::Uuid::new_v4().to_string(), 0).map_err(|_| ())?;
        Ok(Self {
            runtime,
            state: State::Waiting,
            began: now,
            since: now,
            host: None,
            bubble: None,
        })
    }

    fn apply(&mut self, now: Instant, input: Input) -> Result<(), ()> {
        let binding = self.runtime.binding();
        self.runtime
            .apply(
                now.duration_since(self.began).as_millis() as u64,
                Event { binding, input },
            )
            .map_err(|_| ())?;
        Ok(())
    }

    /// Rendering can take longer than one timer tick on a cold GDI session.
    /// Start the dwell clock at the paint acknowledgement, never before it.
    pub(super) fn painted_at(&mut self, ready: Instant) {
        if self.state == State::Painted {
            self.since = ready.max(self.since)
        }
    }

    pub(super) fn tick(
        &mut self,
        now: Instant,
        current: Option<(Placement, Rect)>,
        mut render: impl FnMut(Cue) -> Result<u64, ()>,
    ) -> Result<State, ()> {
        if self.state != State::Waiting && current != self.host {
            self.state = State::Stopped;
            return Ok(self.state);
        }
        let Some((_, target)) = current else {
            return Ok(self.state);
        };
        let elapsed = now.duration_since(self.since);
        self.state = match self.state {
            State::Waiting => {
                self.host = current;
                self.apply(
                    now,
                    Input::Start {
                        target: "workbench".into(),
                    },
                )?;
                self.apply(now, Input::Enter {})?;
                self.apply(
                    now,
                    Input::Fact {
                        name: "workspace".into(),
                        value: true,
                    },
                )?;
                self.bubble = Some(render(Cue::Clear)?);
                State::Looking
            }
            State::Looking if elapsed >= LOOKUP => {
                if Some(render(Cue::Point(target))?) != self.bubble {
                    return Err(());
                }
                State::Painted
            }
            State::Painted if elapsed >= DISPLAY && elapsed >= MIN_VISIBLE => {
                let hwnd = self.bubble.take().ok_or(())?;
                if render(Cue::Withdraw(hwnd))? != hwnd {
                    return Err(());
                }
                // Only a local fixture fact, never a synthetic click receipt.
                self.apply(
                    now,
                    Input::Fact {
                        name: "bot".into(),
                        value: true,
                    },
                )?;
                if self.runtime.binding().step_id != "configure"
                    || self.runtime.state()["status"] != "active"
                {
                    return Err(());
                }
                State::Private
            }
            State::Private if elapsed >= HANDOFF => State::Stopped,
            _ => return Ok(self.state),
        };
        self.since = now;
        Ok(self.state)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn area() -> (Placement, Rect) {
        (
            Placement {
                x: -1030,
                y: 70,
                width: 1010,
                height: 780,
                scale: 1.5,
                generation: None,
            },
            Rect {
                x: -298,
                y: 440,
                width: 192,
                height: 72,
            },
        )
    }
    #[test]
    fn delayed_lookup_paint_and_withdrawal_leave_a_separate_session_at_its_private_step() {
        let start = Instant::now();
        let mut fixture = Flow::new(start).unwrap();
        let frame = Some(area());
        let mut calls = vec![];
        let mut draw = |cue| {
            calls.push(match cue {
                Cue::Clear => "clear",
                Cue::Point(_) => "point",
                Cue::Withdraw(91) => "withdraw",
                _ => panic!("no other capability in rehearsal"),
            });
            Ok(91)
        };
        for (t, expected) in [
            (0, State::Looking),
            (1000, State::Looking),
            (1250, State::Painted),
            (4400, State::Painted),
            (4550, State::Private),
            (7550, State::Stopped),
        ] {
            assert_eq!(
                fixture.tick(start + Duration::from_millis(t), frame, &mut draw),
                Ok(expected)
            );
        }
        assert_eq!(calls, ["clear", "point", "withdraw"]);
        assert_eq!(fixture.runtime.binding().step_id, "configure");
        assert_eq!(fixture.runtime.state()["status"], "active");
    }
    #[test]
    fn a_slow_first_paint_never_shortens_the_visible_interval() {
        let start = Instant::now();
        let mut flow = Flow::new(start).unwrap();
        let frame = Some(area());
        flow.tick(start, frame, |_| Ok(91)).unwrap();
        flow.tick(start + LOOKUP, frame, |_| Ok(91)).unwrap();
        let ready = start + LOOKUP + Duration::from_millis(130);
        flow.painted_at(ready);
        assert_eq!(
            flow.tick(start + LOOKUP + DISPLAY, frame, |_| panic!()),
            Ok(State::Painted)
        );
        assert_eq!(
            flow.tick(ready + DISPLAY, frame, |_| Ok(91)),
            Ok(State::Private)
        );
    }

    #[test]
    fn hidden_or_moved_fixture_and_missing_paint_never_enter_private() {
        let now = Instant::now();
        let original = area();
        for observed in [
            None,
            Some((
                Placement {
                    x: -1029,
                    ..original.0
                },
                original.1,
            )),
        ] {
            let mut flow = Flow::new(now).unwrap();
            flow.tick(now, Some(original), |_| Ok(91)).unwrap();
            flow.tick(now + LOOKUP, Some(original), |_| Ok(91)).unwrap();
            assert_eq!(
                flow.tick(now + LOOKUP + DISPLAY, observed, |_| panic!()),
                Ok(State::Stopped)
            );
            assert_eq!(flow.runtime.binding().step_id, "bot");
        }
        let mut flow = Flow::new(now).unwrap();
        flow.tick(now, Some(original), |_| Ok(91)).unwrap();
        assert!(flow
            .tick(now + LOOKUP, Some(original), |_| Err(()))
            .is_err());
        assert_eq!(flow.runtime.binding().step_id, "bot");
    }
}
