//! OS activation is a wakeup, never a grant, command or chat target selection.
//! The editor still authenticates its own PID and Core UUID on the native channel.

use std::ffi::OsString;
use uuid::Uuid;

const SCHEME: &str = "dcc-buddy:";
const LAUNCH: &str = "dcc-buddy://launch";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum Launch {
    #[default]
    Ordinary,
    Show,
    Panel,
}

impl Launch {
    pub(crate) fn from_args(args: impl IntoIterator<Item = OsString>) -> Result<Self, ()> {
        let args: Vec<_> = args.into_iter().skip(1).collect();
        let related = args.iter().any(|arg| {
            arg == "--protocol"
                || arg.to_str().is_some_and(|s| {
                    s.get(..SCHEME.len())
                        .is_some_and(|prefix| prefix.eq_ignore_ascii_case(SCHEME))
                })
        });
        if !related {
            return Ok(Self::Ordinary);
        }
        let uri = match args.as_slice() {
            [uri] => uri,
            [flag, uri] if flag == "--protocol" => uri,
            _ => return Err(()),
        };
        Self::parse(uri.to_str().ok_or(())?)
    }

    fn parse(uri: &str) -> Result<Self, ()> {
        if uri == LAUNCH || uri == "dcc-buddy://launch/" {
            return Ok(Self::Show);
        }
        if uri.len() > 144 || !uri.is_ascii() {
            return Err(());
        }
        let rest = uri.strip_prefix(LAUNCH).ok_or(())?;
        let query = rest
            .strip_prefix('/')
            .unwrap_or(rest)
            .strip_prefix('?')
            .ok_or(())?;
        let mut seen = 0;
        for part in query.split('&') {
            let (key, value) = part.split_once('=').ok_or(())?;
            let field = match key {
                "dcc" if matches!(value, "maya" | "houdini" | "3dsmax" | "blender" | "unreal") => 1,
                "instanceId" if canonical_v4(value) => 2,
                "dccPid"
                    if value
                        .parse::<u32>()
                        .is_ok_and(|n| n != 0 && n.to_string() == value) =>
                {
                    4
                }
                _ => return Err(()),
            };
            if seen & field != 0 {
                return Err(());
            }
            seen |= field;
        }
        if seen != 7 {
            return Err(());
        }
        Ok(Self::Panel)
    }

    /// Never forward untrusted raw URLs or ambient environment variables.
    pub(crate) fn wakeup(self) -> &'static str {
        if self == Self::Panel {
            "panel_ready"
        } else {
            "show_main"
        }
    }
}

fn canonical_v4(value: &str) -> bool {
    Uuid::parse_str(value).is_ok_and(|id| {
        id.get_version_num() == 4
            && id.get_variant() == uuid::Variant::RFC4122
            && id.hyphenated().to_string() == value
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "3afabc19-ac34-418b-8b24-d57b211d3caf";

    fn args(values: &[&str]) -> Result<Launch, ()> {
        Launch::from_args(
            std::iter::once("desktop.exe")
                .chain(values.iter().copied())
                .map(OsString::from),
        )
    }

    #[test]
    fn normal_and_bare_launch_are_distinct() {
        assert_eq!(args(&[]), Ok(Launch::Ordinary));
        assert_eq!(args(&["--virtual-monitor"]), Ok(Launch::Ordinary));
        assert_eq!(args(&["--protocol", LAUNCH]), Ok(Launch::Show));
        assert_eq!(args(&["dcc-buddy://launch/"]), Ok(Launch::Show));
        assert_eq!(Launch::Show.wakeup(), "show_main");
    }

    #[test]
    fn each_editor_can_wake_without_redirecting_an_open_conversation() {
        for app in ["maya", "houdini", "3dsmax", "unreal", "blender"] {
            let uri = format!("{LAUNCH}?dcc={app}&instanceId={ID}&dccPid=4294967295");
            assert_eq!(args(&["--protocol", &uri]), Ok(Launch::Panel));
            let reordered = format!("{LAUNCH}/?dccPid=1&instanceId={ID}&dcc={app}");
            assert_eq!(args(&[&reordered]), Ok(Launch::Panel));
            assert_eq!(Launch::Panel.wakeup(), "panel_ready");
        }
    }

    #[test]
    fn rejects_ambiguous_launch_arguments_before_normal_startup() {
        for values in [
            vec!["--protocol"],
            vec!["--protocol", "https://example.invalid/"],
            vec![LAUNCH, LAUNCH],
            vec!["--virtual-monitor", LAUNCH],
            vec!["--protocol", LAUNCH, "--prepare-portable-profile"],
            vec!["dcc-buddy://other"],
            vec!["dcc-buddy://launch?"],
            vec!["dcc-buddy://launch/other"],
            vec!["dcc-buddy://launch#x"],
        ] {
            assert_eq!(args(&values), Err(()), "{values:?}");
        }
    }

    #[test]
    fn no_partial_identity_noncanonical_uuids_or_extra_fields() {
        let prefix = format!("{LAUNCH}?dcc=maya&instanceId={ID}&dccPid=");
        let good = format!("{prefix}1");
        for suffix in [
            "",
            "0",
            "01",
            "4294967296",
            "+1",
            "1#x",
            "1&dccPid=1",
            "1&token=x",
            "1&path=example",
            "1%20",
            "1&cmd=read",
            "1&dcc=maya",
            "1&",
        ] {
            assert!(args(&[&format!("{prefix}{suffix}")]).is_err());
        }
        for bad in [
            good.replace(ID, "bad"),
            good.replace("-418b", "-118b"),
            good.replace("-8b24", "-db24"),
            good.replace("maya", "other"),
            good.replace("dcc=maya&", ""),
            good.replace("&dccPid=1", ""),
            good.replace(&format!("instanceId={ID}&"), ""),
        ] {
            assert!(args(&[&bad]).is_err());
        }
    }
}
