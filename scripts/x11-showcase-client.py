import gi

gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import Gtk, WebKit2  # noqa: E402

import os
from pathlib import Path
from gi.repository import GLib


window = Gtk.Window(title="DCC Buddy")
window.set_default_size(960, 1100)
window.set_resizable(True)
# This window belongs to the private Xvfb session. Allowing that isolated
# window to become the active X11 surface keeps WebKit's document visible so
# the real sidebar polling loop runs at the active display cadence. It cannot
# move the Windows cursor or foreground window because the display is private.
window.set_accept_focus(True)
window.set_focus_on_map(True)
webview = WebKit2.WebView()
settings = webview.get_settings()
settings.set_enable_developer_extras(False)
window.add(webview)
window.connect("destroy", lambda *_args: (print("x11_showcase_destroy", flush=True), Gtk.main_quit()))
webview.connect("load-failed", lambda _view, _event, uri, error: (print(f"x11_showcase_load_failed {uri} {error}", flush=True), False)[1])


def on_load_changed(view, event):
    print(f"x11_showcase_load_changed {event}", flush=True)
    if event == WebKit2.LoadEvent.FINISHED:
        view.run_javascript(
            "JSON.stringify({visibilityState:document.visibilityState,hidden:document.hidden,href:location.href})",
            None,
            on_visibility_probe,
            None,
        )


def on_visibility_probe(view, result, _user_data):
    try:
        value = view.run_javascript_finish(result).get_js_value().to_string()
        Path("/exchange/client-js-state.json").write_text(value, encoding="utf-8")
        print(f"x11_showcase_js_state {value}", flush=True)
    except Exception as error:
        print(f"x11_showcase_js_probe_failed {error}", flush=True)


def write_frame_metrics():
    webview.run_javascript(
        "JSON.stringify(window.__DCC_BUDDY_X11_FRAME_METRICS__ || null)",
        None,
        on_frame_metrics,
        None,
    )
    return GLib.SOURCE_CONTINUE


def on_frame_metrics(view, result, _user_data):
    try:
        value = view.run_javascript_finish(result).get_js_value().to_string()
        if value and value != "null":
            Path("/exchange/sidebar-frame-metrics.json").write_text(value, encoding="utf-8")
    except Exception as error:
        print(f"x11_showcase_metrics_probe_failed {error}", flush=True)


webview.connect("load-changed", on_load_changed)
window.show_all()
window.move(640, 0)
window.present()
print("x11_showcase_window_ready", flush=True)
webview.load_uri(os.environ["DCC_BUDDY_X11_URL"])
GLib.timeout_add(500, write_frame_metrics)
Gtk.main()
print("x11_showcase_exit", flush=True)
