use super::{native_surface::NativeTarget, Action, Mode, Page, StartAt};
use std::cell::Cell;

pub(super) fn rail_title(only: bool) -> &'static str {
    if only {
        tr(
            "只打开左侧工作台",
            "Open Workbench only",
            "ワークベンチのみ開く",
        )
    } else {
        tr(
            "左栏工作台 → 智能机器人",
            "Workbench → Smart Bot",
            "ワークベンチ → ボット",
        )
    }
}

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
        page.title = tr(
            "工作台 · 智能机器人",
            "Workbench · Smart Bot",
            "スマートボット",
        )
        .into();
        let manual = tr("仅定位", "Locate only", "位置のみ");
        page.primary = if automatic {
            tr("自动打开机器人", "Open bot", "自動で開く")
        } else {
            manual
        };
        page.secondary = if automatic { manual } else { "" };
        page
    }
    pub(super) fn auto_binding(target: &NativeTarget, start: StartAt) -> Self {
        let mut page = Self::binding(target);
        page.mode = Mode::AutoStart;
        if start == StartAt::Bot {
            page.title = tr(
                "即将打开智能机器人",
                "Opening Smart Bot",
                "ボットを開きます",
            )
            .into();
        }
        page.primary = tr("取消", "Cancel", "キャンセル");
        page.secondary = "";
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
    pub(super) fn highlighted_workbench() -> Self {
        let mut page = Self::step(0, Mode::Navigating);
        page.body = tr(
            "工作台已高亮。\n小C 不会重复点击。",
            "Workbench is highlighted.\nNo additional click.",
            "ワークベンチが選択されています。\n再クリックは行いません。",
        )
        .into();
        page
    }
    pub(super) fn error(reason: &str) -> Self {
        let body = match reason {
            "railUnverified" => tr(
                "未能唯一确认左栏的「工作台」。\n没有点击，请核对导航栏。",
                "Workbench could not be verified.\nNo click sent. Check the sidebar.",
                "左側の項目を確認できません。\nクリックせず停止しました。",
            ),
            "notRunning" | "tray" | "installation" => tr(
                "请先打开企业微信普通主窗。\n登录和扫码请自行完成。",
                "Open WeCom's main window.\nComplete sign-in privately.",
                "WeCom のメイン画面を開いてください。\nログインはご自身で行ってください。",
            ),
            "busy" => tr(
                "已有自动指引正在进行中。\n请先完成或退出之前的指引。",
                "A guide is already in progress.\nFinish or close it first.",
                "進行中の案内があります。\n先に終了してください。",
            ),
            "autoShellGeometry"=>tr("无法核对工作台与窗口边框，已停止。","Workbench bounds do not align.","枠とウィンドウの位置を確認できません。"),
            "autoGeometryChanged"=>tr("窗口位置或缩放已变，已停止。","Window size or position changed.","ウィンドウの位置や倍率が変わりました。"),
            "autoFocusLost"=>tr("工作台已离开前台，已停止。","Workbench lost focus. Stopped.","作業画面が非アクティブになりました。"),
            "autoWorkbench" => tr(
                "尚未确认工作台处于选中状态。\n请保持应用列表可见，未点击。",
                "Workbench is not verified as active.\nShow the app list. No click sent.",
                "ワークベンチの選択を確認できません。\n一覧を表示してください。未操作です。",
            ),
            "autoArea" => tr(
                "无法核实工作台应用区的范围。\n请展开应用列表，未点击。",
                "Could not verify the app list area.\nExpand the app list. No click sent.",
                "アプリ領域を確認できません。\n一覧を広げてください。未操作です。",
            ),
            "autoCards" => tr(
                "无法确认应用列表中的入口布局。\n请让应用图标完整可见，未点击。",
                "App tile layout is not verified.\nKeep icons fully visible. No click.",
                "アプリ一覧の配置を確認できません。\nアイコン全体を表示してください。",
            ),
            "autoAccessibility" => tr(
                "企微未提供可验证的控件信息。\n请自行核对入口，未执行点击。",
                "No reliable accessibility data.\nCheck the entry. No click sent.",
                "項目の情報を取得できません。\nクリックせず停止しました。",
            ),
            "autoHostHidden" => tr("未核实可见应用区，未执行点击。\n请确认企微工作台应用列表可见。","No verified app area. No click.\nCheck the Workbench app list.","アプリ領域が不明なため未操作です。\nアプリ一覧をご確認ください。"),
            "autoChild" => tr(
                "无法核实应用区子窗口的来源。\n请核对企微工作台，未执行点击。",
                "Cannot verify the app list owner.\nCheck Workbench. No click sent.",
                "子ウィンドウの所有元が不明です。\nクリックせず停止しました。",
            ),
            "autoOccluded" => tr(
                "工作台应用区被其他窗口遮挡。\n请移开遮挡窗口，未执行点击。",
                "Another window covers the app area.\nUncover Workbench. No click sent.",
                "他の画面がアプリ領域を隠しています。\n重なった画面を移動してください。",
            ),
            "autoInputActive" => tr(
                "检测到输入光标，已停止识别。\n请退出输入后再试。",
                "Text input is active. Scan stopped.\nLeave the text field and try again.",
                "入力中のため認識を停止しました。\n入力を終了してからお試しください。",
            ),
            "autoMissing" => tr(
                "未找到智能机器人入口。",
                "Smart Bot was not located.",
                "スマートボットが見つかりません。",
            ),
            "autoAmbiguous" => tr(
                "存在多个可能的智能机器人入口。",
                "Multiple possible Smart Bot entries.",
                "候補が複数あります。",
            ),
            "autoSensitive" => tr(
                "已停止观察。请自行处理私密步骤。",
                "Tracking stopped for private setup.",
                "プライバシー保護のため停止しました。",
            ),
            "autoTimeout" => tr(
                "工作台检查超时，已停止。",
                "The Workbench check timed out.",
                "確認がタイムアウトしました。",
            ),
            "autoTarget" => tr(
                "原工作台窗口不可用或已切换。",
                "The original window is unavailable.",
                "元のウィンドウを確認できません。",
            ),
            "autoInstallation" => tr(
                "无法核实企业微信安装来源。",
                "Cannot verify the WeCom installation.",
                "WeCom の提供元を確認できません。",
            ),
            "cueUnavailable" => tr(
                "未确认小 C 的指向气泡，未点击。\n请保持工作台可见并留出空间。",
                "Could not show a safe cue. No click.\nLeave room beside the entry.",
                "吹き出しを確認できず未操作です。\n項目の横に余白を空けてください。",
            ),
            "autoRefused" | "autoUnavailable" => tr(
                "无法安全识别工作台应用区。\n未自动点击，不会重试。",
                "Workbench could not be verified.\nNo automatic click or retry.",
                "アプリ領域を確認できません。\n一覧を広げてください。未操作です。\nクリックや再試行は行いません。",
            ),
            "autoExpired" => tr(
                "本轮定位已过期，未重复操作。",
                "The target expired. No retry.",
                "位置情報の有効期限が切れました。",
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
                    "匹配到多个入口，未点击。\n可缩小范围，仅本机识别，不存图。",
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
        if matches!(mode, Mode::AutoMissing | Mode::AutoAmbiguous) {
            let text = if mode == Mode::AutoAmbiguous {
                tr(
                    "未点击，有多个相似入口。\n请先核对当前应用列表。",
                    "Multiple matches. No click.\nCheck the app list first.",
                    "複数の候補があるため未操作です。\nアプリ一覧を確認してください。",
                )
            } else {
                tr(
                    "未找到唯一入口，未点击。\n请确认图标与名称均可见。",
                    "No unique match. No click.\nCheck the icon and label.",
                    "一意に確認できず未操作です。\nアイコンと名前を表示してください。",
                )
            };
            let mut page = Self::new(
                mode,
                title,
                text,
                "",
                tr("重新识别", "Check again", "再確認"),
            );
            page.step = Some(1);
            return page;
        }
        if matches!(mode, Mode::CheckWorkbench | Mode::InputActive) {
            let instructions = if mode == Mode::InputActive {
                tr(
                    "请退出输入，打开左侧「工作台」。\n看到应用列表后再继续。",
                    "Leave the text field. Open Workbench\nfrom the sidebar to see the app list.",
                    "入力を終了し、左側のワークベンチで\nアプリ一覧を表示してください。",
                )
            } else {
                tr(
                    "无法确认工作台，未执行点击。\n请显示应用列表，再继续。",
                    "Workbench unverified. No click.\nShow the app list to continue.",
                    "ワークベンチを確認できません。\nアプリ一覧を表示してください。",
                )
            };
            let mut page = Self::new(
                mode,
                title,
                instructions,
                tr("已在工作台", "App list visible", "一覧を表示済み"),
                "",
            );
            page.step = Some(0);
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
                "即将打开箭头所指入口。\n按 Esc 或点 × 可取消。",
                "Opening the indicated entry…\nPress Esc or × to cancel.",
                "矢印の項目を開きます。\nEsc または × で中止できます。",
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
        let primary = if mode == Mode::Navigating {
            tr("取消", "Cancel", "キャンセル")
        } else if busy {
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
