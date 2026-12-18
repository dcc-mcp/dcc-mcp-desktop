use super::{native_surface::NativeTarget, Action, Mode, Page};
use std::cell::Cell;

#[derive(Clone, Copy)]
pub(super) enum Locale {
    Chinese,
    English,
    Japanese,
}
impl Locale {
    pub fn parse(tag: &str) -> Self {
        match tag.split('-').next().unwrap_or_default() {
            "ja" => Self::Japanese,
            "en" => Self::English,
            _ => Self::Chinese,
        }
    }
}
thread_local! {static LANGUAGE:Cell<Locale>=const {Cell::new(Locale::Chinese)};}
pub(super) fn set(lang: Locale) {
    LANGUAGE.with(|c| c.set(lang))
}
pub(super) fn tr(zh: &'static str, en: &'static str, ja: &'static str) -> &'static str {
    LANGUAGE.with(|c| match c.get() {
        Locale::Chinese => zh,
        Locale::English => en,
        Locale::Japanese => ja,
    })
}
impl Page {
    pub(super) fn without_anchor(&self) -> Page {
        if matches!(self.mode, Mode::Matched | Mode::AreaMatched) {
            Self::step(self.step.unwrap_or(0), Mode::Stale)
        } else {
            self.clone()
        }
    }

    fn new(
        mode: Mode,
        title: &str,
        body: &str,
        primary: &'static str,
        secondary: &'static str,
    ) -> Self {
        Self {
            step: None,
            mode,
            title: title.into(),
            body: body.into(),
            primary,
            secondary,
        }
    }
    pub(super) fn waiting() -> Self {
        Self::new(
            Mode::Waiting,
            tr("企业微信", "WeCom", "WeCom"),
            tr(
                "正在准备指引…\n登录、创建和授权请自行操作。",
                "Preparing your guide…\nSign in and authorize privately.",
                "案内を準備中…\nログイン・作成・認証はご自身で。",
            ),
            "",
            "",
        )
    }
    pub(super) fn fixture() -> Self {
        Self::new(
            Mode::Fixture,
            "工作台",
            "测试位置  ·  只跟随此窗口\n最小化或移动宿主以检查跟随。",
            "切换位置",
            "",
        )
    }
    pub(super) fn primary_action(&self) -> Action {
        match self.mode {
            Mode::AreaMissing | Mode::AreaAmbiguous | Mode::AreaExpired | Mode::AreaCancelled => {
                Action::Area
            }
            Mode::OfferLaunch => Action::OpenApp,
            Mode::Recover => Action::Recheck,
            _ => Action::Proceed,
        }
    }

    pub(super) fn launching() -> Self {
        Self::new(
            Mode::Waiting,
            tr("正在打开企业微信", "Opening WeCom", "WeCom を起動中"),
            tr(
                "请自行完成登录或扫码。\n找到普通主窗后再确认导航。",
                "Complete sign-in privately.\nConfirm the new window to continue.",
                "ログインはご自身で。\nメイン画面を確認して進んでください。",
            ),
            "",
            "",
        )
    }

    pub(super) fn recover(reason: &str) -> Self {
        let body = match reason {
            "installation" => tr(
                "未确认官方安装位置。\n请先检查企业微信的安装。",
                "Could not verify the installation.\nCheck WeCom in Program Files.",
                "インストール先を確認できません。\nWeCom の導入状況をご確認ください。",
            ),
            "tray" => tr(
                "企业微信可能在托盘或登录中。\n请自行打开普通主窗再检测。",
                "WeCom may be in the tray.\nShow its main window, then retry.",
                "トレイやログイン画面を確認し、\nメイン画面を開いて再検出してください。",
            ),
            "login" => tr(
                "尚未找到普通主窗。请自行完成\n登录或扫码，然后重新检测。",
                "Waiting for the main window.\nSign in privately, then check again.",
                "メイン画面を待っています。\nログイン後に再検出してください。",
            ),
            "ambiguous" => tr(
                "检测到多个企业微信主窗。\n请只保留目标主窗可见。",
                "Multiple WeCom windows found.\nLeave only one main window visible.",
                "メイン画面が複数あります。\n対象の画面のみ表示してください。",
            ),
            _ => tr(
                "未找到可用的 DCC-CUA。\n请检查本机引导组件。",
                "DCC-CUA is unavailable.\nCheck the local provider.",
                "DCC-CUA が利用できません。\n構成を確認してください。",
            ),
        };
        Self::new(
            Mode::Recover,
            tr("需要确认主窗", "Check WeCom", "画面を確認"),
            body,
            tr("重新检测", "Check again", "再検出"),
            "",
        )
    }

    pub(super) fn launch() -> Self {
        Self::new(
            Mode::OfferLaunch,
            tr("企业微信未运行", "WeCom is closed", "WeCom は未起動です"),
            tr(
                "打开后请自行登录。\n仅在普通主窗开始导航。",
                "Sign in yourself. Only continue\nfrom the main window.",
                "ログインはご自身で。\nメイン画面から開始してください。",
            ),
            tr("打开企业微信", "Open WeCom", "WeCom を開く"),
            "",
        )
    }
    pub(super) fn binding(target: &NativeTarget) -> Self {
        let body = format!(
            "provider=dcc-cua  runtime={}\nPID={}  HWND={}",
            target.runtime, target.pid, target.hwnd
        );
        let only = tr("仅指引", "Hints only", "案内のみ");
        Self::new(
            if target.navigation_hints {
                Mode::CanResume
            } else {
                Mode::Bind
            },
            tr(
                "工作台 → 智能机器人",
                "Workbench → Bot",
                "ワークベンチ → ボット",
            ),
            &body,
            if target.navigation {
                tr("开始自动导航", "Auto: 2 steps", "2 段階を移動")
            } else {
                only
            },
            if target.navigation { only } else { "" },
        )
    }
    pub(super) fn bot_binding(target: &NativeTarget, automatic: bool) -> Self {
        let mut page = Self::binding(target);
        page.mode = Mode::ResumeChoice;
        page.title = tr("只查智能机器人", "Smart Bot only", "スマートボットのみ").into();
        let manual = tr("仅定位", "Locate only", "位置のみ");
        page.primary = if automatic {
            tr("仅打开机器人", "Open bot only", "ボットを開く")
        } else {
            manual
        };
        page.secondary = if automatic { manual } else { "" };
        page
    }
    pub(super) fn handoff() -> Self {
        Self::new(
            Mode::Return,
            tr("操作已交给你", "Your turn", "手動設定"),
            tr(
                "已停止观察。请自行配置机器人。\n完成后打开 DCC Buddy 验证。",
                "Tracking stopped. Configure privately.\nThen verify in DCC Buddy.",
                "追跡を停止しました。設定完了後に\nDCC Buddy で接続を確認してください。",
            ),
            tr("返回验证", "Verify in app", "接続の確認へ"),
            "",
        )
    }
    pub(super) fn error(reason: &str) -> Self {
        let body = match reason {
            "notRunning" | "tray" | "installation" => tr(
                "请先打开企业微信普通主窗。\n登录和扫码请自行完成。",
                "Open WeCom's main window.\nComplete sign-in privately.",
                "WeCom のメイン画面を開いてください。\nログインはご自身で行ってください。",
            ),
            "regionRefused" => tr(
                "无法确认选区安全，已停止识别。\n请自行核对页面。",
                "Selection was not accepted.\nCheck the page manually.",
                "安全を確認できないため停止しました。\nご自身で画面を確認してください。",
            ),
            "ocrUnavailable" => tr(
                "本机识别不可用，未执行点击。\n请自行核对机器人入口。",
                "Local recognition unavailable.\nNo click was sent.",
                "ローカル認識を利用できません。\nクリックは行いません。",
            ),
            "runtimeMissing" | "profileMismatch" => tr(
                "请核对本地 DCC-CUA 版本和配置。",
                "Check your local DCC-CUA build.",
                "DCC-CUA の設定を確認してください。",
            ),
            "ambiguous" => tr(
                "检测到多个主窗，请明确目标后重试。",
                "Multiple main windows found.",
                "複数のメイン画面が見つかりました。",
            ),
            "changed" | "focus" | "targetUnavailable" => tr(
                "目标已变化或不可用，未继续操作。",
                "Target changed or unavailable.",
                "対象を確認できないため停止しました。",
            ),
            "navigationRefused" | "guideRefused" | "denied" | "navigationTimeout"
            | "grantTimeout" => tr(
                "未获得定位授权，已停止。\n不会自动重试。",
                "Access not granted. Stopped.\nNo automatic retry.",
                "許可が得られず停止しました。\n自動再試行は行いません。",
            ),
            "cleanup" => tr(
                "未确认权限已释放。\n请勿继续处理敏感信息。",
                "Cleanup not confirmed.\nDo not enter credentials.",
                "権限の解除を確認できません。\n機密情報を入力しないでください。",
            ),
            "interrupted" | "protection" => tr(
                "中断保护已触发或尚未就绪。",
                "Interrupted or protection unavailable.",
                "中断または保護機能が利用できません。",
            ),
            "uncertain" => tr(
                "无法确认是否打开，请自行核对。\n不会再次点击。",
                "Please check the page yourself.\nNo clicks will be repeated.",
                "画面を確認してください。\nクリックは再試行しません。",
            ),
            _ => tr(
                "无法核对窗口状态。\n请检查本地 DCC-CUA。",
                "Unable to verify this window.\nCheck DCC-CUA.",
                "ウィンドウを確認できません。\nDCC-CUA を確認してください。",
            ),
        };
        Self::new(
            Mode::Stopped,
            tr("指引已停止", "Guide stopped", "案内を停止"),
            body,
            tr("关闭", "Close", "閉じる"),
            "",
        )
    }
    pub(super) fn step(index: usize, mode: Mode) -> Self {
        let title = if index == 0 {
            tr(
                "1 / 2   工作台",
                "1 / 2   Workbench",
                "1 / 2   ワークベンチ",
            )
        } else {
            tr(
                "2 / 2   智能机器人",
                "2 / 2   Smart Bot",
                "2 / 2   スマートボット",
            )
        };
        if matches!(
            mode,
            Mode::AreaMissing | Mode::AreaAmbiguous | Mode::AreaExpired | Mode::AreaCancelled
        ) {
            let body = match mode {
                Mode::AreaAmbiguous => tr(
                    "匹配到多个入口，请只框一个。\n仅本机识别，不存图。",
                    "Multiple matches. Select one entry.\nLocal only. No image saved.",
                    "複数の候補があります。1 件のみ選択。\n端末内のみ。画像は保存しません。",
                ),
                Mode::AreaExpired => tr(
                    "本次框选已过期。可重新框选。\n仅本机识别，不存图。",
                    "Selection expired. Select again.\nLocal only. No saved image.",
                    "選択期限が切れました。\n端末内のみ。画像は保存しません。",
                ),
                Mode::AreaCancelled => tr(
                    "已取消。可重新框选图标和文字。\n仅本机识别，不存图。",
                    "Cancelled. Select the icon and label.\nLocal only. No saved image.",
                    "キャンセルしました。\n端末内のみ。画像は保存しません。",
                ),
                _ => tr(
                    "未定位。请框选机器人图标和文字。\n仅本机识别，不存图。",
                    "Select the bot icon and label.\nLocal only. No saved image.",
                    "ボットのアイコンと文字を選択。\n端末内のみ。画像は保存しません。",
                ),
            };
            let mut page = Self::new(
                mode,
                title,
                body,
                tr("框选入口", "Select area", "範囲選択"),
                tr("重新定位", "Locate again", "再検出"),
            );
            page.step = Some(1);
            return page;
        }
        if mode == Mode::Unconfirmed {
            let mut page = Self::new(
                mode,
                title,
                tr(
                    "未能核实工作台内的机器人入口。\n请确认页面后重新定位。",
                    "Could not verify this entry in\nWorkbench. Check the page first.",
                    "ワークベンチ内の項目を確認できません。\n画面の確認後に再検出してください。",
                ),
                "",
                tr("重新定位", "Locate again", "再検出"),
            );
            page.step = Some(1);
            return page;
        }
        let body = match mode {
            Mode::AreaChoosing => tr(
                "正在准备本地框选…\n不含聊天、扫码或凭据。",
                "Preparing a local selection…\nExclude chats and credentials.",
                "範囲選択を準備中…\n会話や認証情報は含めないでください。",
            ),
            Mode::AreaMatched => tr(
                "本地识别仅供指引，不会自动点击。\n请自行打开后再确认。",
                "Local hint only. No automatic click.\nOpen the entry, then confirm.",
                "端末内の目印です。クリックしません。\nご自身で開いてから確認してください。",
            ),
            Mode::Matched => tr(
                "箭头指向当前入口。\n请自行打开并确认。",
                "Follow the arrow.\nOpen the entry, then confirm.",
                "矢印の項目を開いてから\n確認してください。",
            ),
            Mode::Tracking => tr(
                "正在核对入口位置…\n请保持企微普通主窗在前台。",
                "Locating the entry…\nKeep WeCom in front.",
                "対象の位置を確認中…\nWeCom を前面にしてください。",
            ),
            Mode::Navigating => tr(
                "正在打开此入口…\n请勿重复点击。",
                "Opening this entry…\nPlease do not click again.",
                "移動中です。\n繰り返しクリックしないでください。",
            ),
            Mode::Sent => tr(
                "已请求打开工作台。请核对页面，\n确认后再定位智能机器人。",
                "Workbench requested. Check the page\nbefore moving to Smart Bot.",
                "画面を確認してから次の項目に\n進んでください。",
            ),
            Mode::Delivered => tr(
                "已发出导航请求，请核对页面。\n确认前不要进入创建或授权页面。",
                "Request sent. Check the page.\nConfirm before private setup.",
                "要求を送信しました。\n設定の前に画面を確認してください。",
            ),
            Mode::Unknown => tr(
                "未确认是否打开，请自行核对。\n已停止观察，不会重试。",
                "Result not confirmed. Check the page.\nTracking stopped. No retry.",
                "結果は未確認です。画面を確認して\nください。再試行しません。",
            ),
            Mode::Stale => tr(
                "位置已变化，已撤下旧箭头。\n请重新定位或自行确认。",
                "Position changed. Locate again\nor confirm the page manually.",
                "位置が変わりました。\n再検出または手動で確認してください。",
            ),
            _ if index == 0 => tr(
                "未找到唯一入口。把「标记位置」\n拖到工作台，仅供指引。",
                "No unique match. Drag Mark to\nWorkbench for a visual hint.",
                "一意の対象がありません。\n「位置指定」を項目までドラッグ。",
            ),
            _ => tr(
                "未找到唯一入口。可拖动标记到\n智能机器人，配置前收起。",
                "Drag Mark to Smart Bot for a hint.\nDismiss before private setup.",
                "「位置指定」を項目までドラッグ。\n設定の前に閉じてください。",
            ),
        };
        let busy = matches!(mode, Mode::Tracking | Mode::Navigating | Mode::AreaChoosing);
        let primary = if busy {
            ""
        } else if index == 0 {
            tr("已进入工作台", "Opened", "移動しました")
        } else {
            tr("收起并交接", "Hand over", "案内を終了")
        };
        let secondary = if busy || matches!(mode, Mode::Sent | Mode::Delivered | Mode::Unknown) {
            ""
        } else {
            tr("重新定位", "Locate again", "再検出")
        };
        let mut page = Self::new(mode, title, body, primary, secondary);
        page.step = Some(index);
        page
    }
}
