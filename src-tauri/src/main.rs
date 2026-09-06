// Prevents a console window opening alongside the app on Windows. This app is
// macOS-only today, and the attribute costs nothing if that changes.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! The host: a window, and the Node server behind it.
//!
//! Deliberately almost nothing. The application is 24k lines of TypeScript that
//! already runs, and rewriting it in Rust would be a second app rather than a
//! port — see docs/TauriPort.md. What Rust is here for is the part a shell
//! script cannot do well: owning the window, and owning the sidecar's life so
//! that closing one closes the other.

use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{Manager, RunEvent, TitleBarStyle, WebviewUrl, WebviewWindowBuilder};

/// The sidecar, kept so the exit handler can reach it.
struct Sidecar(Mutex<Option<Child>>);

/// The sidecar's pid, again — reachable from a signal handler, which the
/// `Sidecar` above is not.
static SERVER_PID: AtomicI32 = AtomicI32::new(0);

/// SIGTERM, SIGINT and SIGHUP, which Tauri does not handle.
///
/// `RunEvent::Exit` covers the ways a person closes an app: Cmd-Q, the red
/// button, Quit from the Dock. It does not cover a signal — tao installs no
/// handler, so the host dies where it stands and the sidecar it started is
/// reparented to launchd and carries on. That is a Node server still holding a
/// port and a database lock with no window attached to it, and nothing left
/// that knows how to stop it. `killall Ripgrade`, a logout, or a crash reporter
/// all arrive this way.
///
/// The handler does the least that is correct, because almost nothing may be
/// called from one: `kill` and `_exit` are both async-signal-safe, and the
/// waiting is left to the child. The server gets its SIGTERM and runs the same
/// cancels the Stop buttons run; it is orphaned while it does so, but it is
/// alive, and finishing that cleanup is the whole point.
extern "C" fn on_signal(_signal: libc::c_int) {
    let pid = SERVER_PID.load(Ordering::SeqCst);
    if pid > 0 {
        unsafe { libc::kill(pid, libc::SIGTERM) };
    }
    unsafe { libc::_exit(0) }
}

fn install_signal_handlers() {
    for signal in [libc::SIGTERM, libc::SIGINT, libc::SIGHUP] {
        unsafe { libc::signal(signal, on_signal as *const () as libc::sighandler_t) };
    }
}

/// A port the kernel says is free.
///
/// Asked for rather than assumed. Docker fixes 3000 inside the container and
/// maps 6969 outside; an app on somebody's laptop can assume neither, and a
/// hardcoded port that turns out to be taken fails as a blank window with no
/// explanation. Binding to port 0 and reading back what was given is the only
/// way to ask the question.
///
/// There is a gap between closing this listener and the server binding the same
/// port. Nothing can close it — the server binds the port itself, in another
/// process — and on a desktop machine nothing is racing for ports fast enough
/// to lose it.
fn free_port() -> std::io::Result<u16> {
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let port = listener.local_addr()?.port();
    drop(listener);
    Ok(port)
}

/// Starts the server, with the three pieces of environment it cannot do without.
fn spawn_server(resources: &PathBuf, data_dir: &PathBuf, port: u16) -> std::io::Result<Child> {
    let bin = resources.join("bin");

    // Every subprocess in lib/ is spawned by bare name — mkvmerge, ffmpeg,
    // dovi_tool, dovi_convert, mediainfo — so this one variable is what points
    // all five at the bundled copies without a line of application code
    // changing. The system directories stay behind it because dovi_convert
    // shells out to small things like `uname`; Homebrew is not added back, and
    // an app that needed it would have failed its whole purpose.
    let path = format!(
        "{}:/usr/bin:/bin:/usr/sbin:/sbin",
        bin.display()
    );

    Command::new(bin.join("node"))
        .arg(resources.join("server/server.js"))
        .env("PATH", path)
        // lib/data-dir.ts derives its fallbacks from process.cwd(), which in a
        // bundle is not the project and may be `/` — and if it were the bundle,
        // the bundle is read-only and signed. The environment already outranks
        // every other source in that file, for the reason the Dockerfile gives
        // about images. A bundle is the same argument.
        .env("RIPGRADE_DATA_DIR", data_dir)
        .env("PORT", port.to_string())
        // 127.0.0.1 rather than 0.0.0.0. The container binds wide on purpose,
        // so a NAS install is reachable from another machine; a desktop app has
        // no such reason, and binding wide would put somebody's whole library on
        // the local network without them asking.
        .env("HOSTNAME", "127.0.0.1")
        .env("NODE_ENV", "production")
        // Read by lib/desktop.ts. Set here and nowhere else: a container does
        // not set it and neither does `next dev`, so the few places that behave
        // differently inside the app can tell where they are.
        .env("RIPGRADE_DESKTOP", "1")
        // The seven licence texts, which only the bundle owes anybody — see
        // lib/licences.ts. Named rather than derived, so that moving the payload
        // is one edit here instead of a relative path guessed at from wherever
        // the server happens to have chdir'd to.
        .env("RIPGRADE_LICENSES_DIR", resources.join("licenses"))
        // Closed rather than inherited. ffmpeg reads stdin for keyboard control
        // unless told not to, and lib/convert.ts spawns with `stdio: ignore` for
        // the same reason; a server handed a terminal it never reads is a
        // process that can block on one.
        .stdin(Stdio::null())
        .spawn()
}

/// The port a `http://host:port` URL names.
///
/// Enough parsing for the two URLs this program ever has: one it built itself
/// from a port the kernel gave it, and one a developer put in an environment
/// variable. Anything else falls back to 80, which will fail to connect and say
/// so, rather than being wrong quietly.
fn port_of(url: &str) -> u16 {
    url.rsplit(':')
        .next()
        .and_then(|tail| tail.trim_end_matches('/').parse().ok())
        .unwrap_or(80)
}

/// Waits for the server to answer, then puts it in the window.
///
/// A connect rather than an HTTP request: the question is whether the port is
/// listening, and the first real request should be the one the webview makes.
fn wait_then_navigate(handle: tauri::AppHandle, url: String) {
    let port = port_of(&url);
    let deadline = Instant::now() + Duration::from_secs(90);

    while Instant::now() < deadline {
        if TcpStream::connect(("127.0.0.1", port)).is_ok() {
            if let Some(window) = handle.get_webview_window("main") {
                if let Ok(parsed) = url.parse() {
                    let _ = window.navigate(parsed);
                }
            }
            return;
        }
        std::thread::sleep(Duration::from_millis(50));
    }

    // Ninety seconds is far past a cold start of a 112MB runtime, so reaching
    // here means the server is not coming. The splash stays up saying "starting
    // up", which is the one thing that is no longer true — but a window that
    // lies quietly is better than one that vanishes, and the terminal has the
    // server's own output for anyone who goes looking.
    eprintln!("The server did not start listening on {url} within 90s.");
}

/// SIGTERM, and time to act on it.
///
/// The server has a handler for this in instrumentation.ts: it runs the same
/// cancels the Stop buttons run, each of which kills a whole process group, and
/// lets the children's close handlers delete what they left half-built. A
/// SIGKILL here would skip all of that and leave a mux still writing to the
/// drive with nothing to hand its work to.
///
/// So the signal is sent and then waited on. Three seconds is the server's own
/// two-second budget plus room to actually exit.
fn stop_server(child: &mut Child) {
    #[cfg(unix)]
    unsafe {
        libc::kill(child.id() as i32, libc::SIGTERM);
    }

    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        match child.try_wait() {
            Ok(Some(_)) => return,
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(_) => break,
        }
    }

    // It did not go. Now it is killed — a job left half-finished is worse than
    // this, but a process that outlives its window is worse than both: nothing
    // would ever bring it down, and the next launch would find its port taken
    // and its database locked.
    let _ = child.kill();
    let _ = child.wait();
}

fn main() {
    let app = tauri::Builder::default()
        .setup(|app| {
            // "app" rather than anything closer to the product name: Tauri stages
            // resources next to the binary during a build, and a destination
            // named `ripgrade` collides with the executable Cargo puts there.
            // A server somebody else is already running — `scripts/dev-app.sh`
            // starts `next dev` with the same environment the sidecar gets, and
            // points this at it. The window, the overlaid title bar and the drag
            // strip are then the real ones while the page hot-reloads, which is
            // the only way to work on any of them without a five-minute build
            // between each look.
            //
            // Nothing is spawned in that case, and nothing is torn down either:
            // the process this did not start is not this process's to kill.
            let url = match std::env::var("RIPGRADE_DEV_URL") {
                Ok(dev) if !dev.is_empty() => {
                    eprintln!("Ripgrade: using the server at {dev}");
                    dev
                }
                _ => {
                    let resources = app.path().resource_dir()?.join("app");

                    // ~/Library/Application Support/co.drivea.ripgrade. Outside
                    // the bundle because the bundle is read-only and signed, and
                    // writing a database into it would fail — or, if it somehow
                    // did not, would break the signature.
                    let data_dir = app.path().app_data_dir()?;
                    std::fs::create_dir_all(&data_dir)?;

                    let port = free_port()?;
                    let child = spawn_server(&resources, &data_dir, port)?;
                    SERVER_PID.store(child.id() as i32, Ordering::SeqCst);
                    install_signal_handlers();
                    app.manage(Sidecar(Mutex::new(Some(child))));

                    format!("http://127.0.0.1:{port}")
                }
            };

            // The window opens now, on the bundled splash, rather than after
            // the server answers. Same second and a half either way; the
            // difference is whether it is spent looking at a window or at a
            // bouncing Dock icon.
            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Ripgrade")
                .inner_size(1440.0, 900.0)
                .min_inner_size(880.0, 600.0)
                // The page goes all the way up, and the title bar is a pane of
                // glass over it with the traffic lights floating on top.
                //
                // The default draws an opaque strip across the top of the
                // window, and this app's whole top edge is something to look
                // at: a film's backdrop reaching the top of the frame, the
                // rail's glass carrying on up behind it. A black bar above all
                // of that is a window pretending the picture starts an inch
                // down.
                //
                // The lights still need their corner. `[data-desktop="on"]` in
                // globals.css is what holds the rail's mark clear of them, and
                // the strip stays draggable because the title bar is still
                // there — it is transparent, not gone.
                .title_bar_style(TitleBarStyle::Overlay)
                // And the name goes with it. It is on the mark in the rail, two
                // centimetres below and larger, and a window does not need to
                // say what it is twice.
                .hidden_title(true)
                .build()?;

            let handle = app.handle().clone();
            std::thread::spawn(move || wait_then_navigate(handle, url));

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("could not start Ripgrade");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            if let Some(sidecar) = handle.try_state::<Sidecar>() {
                if let Ok(mut guard) = sidecar.0.lock() {
                    if let Some(mut child) = guard.take() {
                        stop_server(&mut child);
                    }
                }
            }
        }
    });
}
