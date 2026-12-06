// Observe, sanitise, queue, deliver. Everything else happens on the server.
// Same wire contract as @datacub/react-native: app batches to /v1/batch.
// No public method throws. Nothing runs at import.

import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';

import 'io.dart' as io;
import 'scrub.dart';
import 'version.dart';

const _idle =
    30 * 60 * 1000; // 30 minutes, as the web and the server's session rule
const _day = 24 * 60 * 60 * 1000; // session maximum
const _maxAge = 29 * _day; // the server refuses events older than 30 days
const _file = 'datacub_state.json';
final _uuidRe = RegExp(
    r'^[0-9a-f]{8}-[0-9a-f]{4}-[47][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$');
final _keyRe = RegExp(r'^(?:pk_(?:live|test)_[A-Za-z0-9]{24,48}|[a-z0-9]{8})$');
// plain http only to this machine, the Android emulator's host or a private network, for development
final _hostRe = RegExp(
    r'^https://|^http://(?:localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+)[:/]');
final _appIdRe = RegExp(r'^[A-Za-z0-9_.-]{1,155}$');

/// The channel to the plugin's Android and iOS code.
@visibleForTesting
const channel = MethodChannel('to.datacub.flutter');

typedef Ev = Map<String, Object?>;

/// Overrides the platform name ('android' or 'ios') in tests on a desktop.
@visibleForTesting
String? debugPlatform;
String get _platform => debugPlatform ?? io.platform;

void _warn(String msg, [bool always = false]) {
  if (always || kDebugMode) debugPrint('[datacub] $msg');
}

// Every entry point is wrapped: an SDK fault must never reach the app.
void _guard(void Function() f) {
  try {
    f();
  } catch (_) {}
}

final _rand = () {
  try {
    return Random.secure();
  } catch (_) {
    return Random();
  }
}();

/// v4 for anon_id, v7 (time-ordered) for session and event ids.
String uuid([int? v7]) {
  final b = List<int>.generate(16, (_) => _rand.nextInt(256));
  if (v7 != null) {
    for (var i = 5, t = v7; i >= 0; i--, t ~/= 256) {
      b[i] = t & 255;
    }
  }
  b[6] = (b[6] & 15) | (v7 != null ? 0x70 : 0x40);
  b[8] = (b[8] & 63) | 128;
  final h = b.map((x) => x.toRadixString(16).padLeft(2, '0')).join();
  return '${h.substring(0, 8)}-${h.substring(8, 12)}-${h.substring(12, 16)}-${h.substring(16, 20)}-${h.substring(20)}';
}

enum _State { pending, granted, notRequired, denied }

class Client with WidgetsBindingObserver {
  bool _started = false;
  bool _ready = false;
  Future<void> _loaded = Future.value();
  String _key = '';
  String _endpoint = '';
  String? _appId;
  String? _path; // the state file, when the platform gave a folder
  bool _persistent = false;
  Ev _context = {};
  // While tracking, what events carry: 'granted' after grant(), 'not_required' when tracking
  // started at init. Tracking is on in those two states only.
  _State _state = _State.pending;
  bool get _on => _state == _State.granted || _state == _State.notRequired;
  bool _optout = false; // a revoke remembered on this device
  String?
      _granted; // the consent last recorded here, so a grant at every launch sends $consent once
  String _anon = '';
  String? _user;
  String? _account;
  (String, String?, Ev)? _pendingUser;
  String _sid = '';
  int _sStart = 0;
  int _sLast = 0;
  String? _current;
  bool _unsent =
      false; // a screen shown while the app was not in the foreground
  Ev _unsentProps = {};
  bool _active = true;
  int _seq = 0;
  List<Ev> _queue = [];
  List<Ev> _sending = [];
  int _lost =
      0; // events discarded (overflow, over-size, too old), sent as the batch's `dropped`
  int _attempts = 0;
  bool _stopped = false;
  Timer? _timer;
  Timer? _saveTimer;
  Future<bool>? _inflight;
  Future<void> _writing = Future.value();
  final _sizes = Expando<int>();
  final List<void Function()> _early = [];

  int _now() => DateTime.now().millisecondsSinceEpoch;

  int _size(Ev e) => _sizes[e] ??= utf8.encode(jsonEncode(e)).length;

  // ---- storage: one JSON file; with requireConsent nothing is written before grant()

  Future<void> _load() async {
    if (_path == null) {
      _warn(
          'no storage folder: ids and queued events last only until the app closes',
          true);
      return;
    }
    String? raw;
    try {
      raw = await io.readFile(_path!);
      _persistent = true;
    } catch (_) {
      _warn('storage read failed: running in memory', true);
      return;
    }
    Map<String, Object?> s = {};
    try {
      final o = raw == null ? null : jsonDecode(raw);
      if (o is Map<String, Object?>) s = o;
    } catch (_) {}
    // anything that does not look like what the SDK wrote is ignored, never trusted
    final a = s['a'];
    if (a is String && _uuidRe.hasMatch(a)) {
      _anon = a;
      _user = validId(s['u'], const []);
      _account = validId(s['c'], const []);
      final sid = s['s'], ss = s['ss'], sl = s['sl'];
      if (sid is String && _uuidRe.hasMatch(sid) && ss is int && sl is int) {
        _sid = sid;
        _sStart = ss;
        _sLast = sl;
      }
    }
    _optout = s['o'] == 1;
    final g = s['g'];
    _granted = g is String ? g : null;
    final q = s['q'];
    if (q is List) {
      for (final e in q) {
        if (e is Map<String, Object?> &&
            e['uuid'] is String &&
            e['event'] is String &&
            e['ts'] is String &&
            e['anon_id'] is String) {
          _queue.add(e);
        } else {
          _lost++;
        }
      }
    }
    _cap();
  }

  // At most one write per 100 ms, so a burst of events is one write. Leaving the foreground writes
  // at once.
  void _save([bool now = false]) {
    if (now) {
      _write();
    } else {
      _saveTimer ??= Timer(const Duration(milliseconds: 100), _write);
    }
  }

  Future<void> _write() {
    _saveTimer?.cancel();
    _saveTimer = null;
    if (_path == null || !_persistent || !_on) return _writing;
    final data = jsonEncode({
      'a': _anon,
      'u': _user,
      'c': _account,
      's': _sid,
      'ss': _sStart,
      'sl': _sLast,
      'g': _granted,
      // the batch being sent stays stored until the server has it
      'q': [..._sending, ..._queue],
    });
    return _put(data);
  }

  // writes run one after another, never two at once on the same file
  Future<void> _put(String data) => _writing = _writing.then((_) async {
        try {
          await io.writeFile(_path!, data);
        } catch (_) {
          _persistent = false;
          _warn(
              'storage write failed: ids and queued events now last only until the app closes',
              true);
        }
      });

  // after a revoke the one stored value is the opt-out flag and nothing else
  void _wipe() {
    if (_path != null) _put('{"o":1}');
  }

  // ---- events

  // 30 minutes idle, 24 hours maximum. Only events count as activity, never app state changes.
  bool _expired(int t) =>
      _sid.isEmpty || t - _sLast > _idle || t - _sStart > _day;

  void _session(int t) {
    if (_expired(t)) {
      _sid = uuid(t);
      _sStart = _sLast = t;
    } else if (t > _sLast) {
      _sLast = t;
    }
  }

  void _emit(String event, Ev properties) {
    if (!_on || _stopped) return;
    final t = _now();
    _session(t);
    if (tally > 0) properties[r'$dropped_count'] = tally;
    tally = 0;
    final e = <String, Object?>{
      'uuid': uuid(t),
      'event': event,
      'ts':
          DateTime.fromMillisecondsSinceEpoch(t, isUtc: true).toIso8601String(),
      'anon_id': _anon,
      'user_id': _user,
      'account_id': _account,
      'session_id': _sid,
      'page_id': null,
      'seq': _seq++,
      'consent_state': _state == _State.granted ? 'granted' : 'not_required',
      'persistence': _persistent ? 'storage' : 'memory',
      'context':
          _current == null ? _context : {..._context, 'screen': _current},
      'properties': properties,
    };
    // 32 KB per serialised event: an over-size event is dropped whole and counted
    if (_size(e) > 32768) {
      _lost++;
      return;
    }
    _queue.add(e);
    _cap();
    _save();
    _schedule();
  }

  void track(String name, Map<String, Object?>? p) {
    final n = eventName(name);
    if (n == null) {
      return _warn('track: invalid event name "${cut(name, 40)}"');
    }
    _emit(n, clean(p));
  }

  // Screen names come from the code (route names), never from what the screen shows. Segments that
  // look like ids or personal data are templated: "Product/4512" is "Product/:id".
  void screen(String name, Map<String, Object?>? p) {
    // a route name can carry the link's query or fragment (deep links): never sent
    final raw = name.split(RegExp('[?#]')).first.trim();
    if (raw.isEmpty || raw.length > 200 || badText(raw)) {
      return _warn('screen: invalid name');
    }
    final n = text(
        raw.split('/').map((s) => s.isEmpty ? s : segment(s)).join('/'), 200);
    if (n == _current) return;
    final prev = _current;
    _current = n;
    _showScreen(clean(p), prev);
  }

  void _showScreen(Ev p, [String? prev]) {
    // a screen shown while the app is in the background (a background launch) is not a view yet
    _unsent = !_active;
    if (prev != null) p[r'$prev_screen'] = prev;
    if (_unsent) {
      _unsentProps = p;
    } else {
      _emit(r'$screen', p);
    }
  }

  // ---- delivery: batched, bounded, at least once, idempotent by event uuid

  // 1,000 events and 1 MB, the oldest go first and are counted. Events the server would refuse as
  // too old are dropped here.
  void _cap() {
    final t = _now();
    var total = 0;
    for (var i = _queue.length - 1; i >= 0; i--) {
      final e = _queue[i];
      total += _size(e);
      final ts =
          DateTime.tryParse(e['ts'] as String)?.millisecondsSinceEpoch ?? 0;
      if (_queue.length - i > 1000 || total > 1048576 || t - ts > _maxAge) {
        _lost += i + 1;
        _queue.removeRange(0, i + 1);
        break;
      }
    }
  }

  void _schedule() {
    // Nothing runs in the background: what is queued waits, stored, for the next foreground.
    // During a backoff the retry timer stands, so an outage is not a storm.
    if (!_active || _stopped || _attempts > 0 || _queue.isEmpty) return;
    if (_queue.length > 19) {
      _timer?.cancel();
      _timer = Timer(Duration.zero, _send);
    } else {
      _timer ??= Timer(const Duration(seconds: 10), _send);
    }
  }

  // At most 50 events and 30 KB per request, at least one.
  List<Ev> _take() {
    var n = 0;
    var b = 200;
    while (n < _queue.length && n < 50) {
      b += _size(_queue[n]) + 1;
      if (b > 30720) break;
      n++;
    }
    if (n == 0) n = 1;
    final out = _queue.sublist(0, n);
    _queue.removeRange(0, n);
    return out;
  }

  Future<bool> _send() {
    _timer?.cancel();
    _timer = null;
    return _inflight ??= _post().catchError((_) => false).then((ok) {
      _inflight = null;
      if (ok) _schedule();
      return ok;
    });
  }

  // True when the batch left the queue (stored, or refused for good). Never throws.
  Future<bool> _post() async {
    if (_stopped || !_on || _queue.isEmpty) return false;
    _sending = _take();
    final dropped = _lost;
    _lost = 0;
    var wait = 0;
    try {
      final res = await io.post(
          _endpoint,
          jsonEncode({
            'api_key': _key,
            'sent_at': DateTime.fromMillisecondsSinceEpoch(_now(), isUtc: true)
                .toIso8601String(),
            'lib': {'name': '@datacub/flutter', 'version': packageVersion},
            if (_appId != null) 'app_id': _appId,
            'events': _sending,
            if (dropped > 0) 'dropped': dropped,
          }));
      final s = res.status;
      // bad key, app not allowed, project suspended: stop until the next launch (the queue stays
      // stored: a short-lived 403 from a proxy must not wipe the offline queue)
      if (s == 401 || s == 403) {
        _stopped = true;
        _warn('ingestion refused this app ($s); sending stopped');
      } else if (s == 408 || s == 429 || s > 499) {
        final ra = int.tryParse(res.retryAfter ?? '') ?? 0;
        wait = ra > 0 ? min(ra, 3600) * 1000 : -1;
      } else {
        _attempts = 0;
        // a 4xx a retry cannot fix: the events are gone, so they are counted
        if (s > 299) {
          _lost += _sending.length + dropped;
        } else {
          // a deleted install starts over, never linked to the deleted history
          try {
            final o = jsonDecode(res.body);
            if (o is Map &&
                o['directives'] is List &&
                (o['directives'] as List).contains('rotate_anon_id')) {
              reset();
            }
          } catch (_) {}
        }
      }
    } catch (_) {
      wait = -1; // offline, timeout or any network failure
    }
    final batch = _sending;
    _sending = [];
    // a refused key keeps its batch stored for the next launch; never re-queue after a revoke:
    // those events must not leave later
    if ((wait != 0 || _stopped) && _on) {
      _queue = [...batch, ..._queue];
      _lost += dropped;
      _cap();
      // Full-jitter backoff from 1 s to 5 minutes, or Retry-After. After 10 failed tries in a row
      // only a new foreground or flush() tries again. Same uuids: the server deduplicates.
      if (!_stopped && ++_attempts < 10 && _active) {
        final ms = wait > 0
            ? wait
            : (_rand.nextDouble() * min(1000 * pow(2, _attempts), 3e5)).round();
        _timer?.cancel();
        _timer = Timer(Duration(milliseconds: ms), _send);
      }
    }
    if (_on) {
      _save();
    } else if (_state == _State.denied) {
      _wipe();
    }
    return wait == 0 && !_stopped;
  }

  Future<void> flush() async {
    await _loaded;
    _attempts = 0;
    while (_queue.isNotEmpty && await _send()) {}
    await _write();
  }

  // ---- app state

  @override
  void didChangeAppLifecycleState(AppLifecycleState s) =>
      _guard(() => _lifecycle(s));

  void _lifecycle(AppLifecycleState s) {
    if (s == AppLifecycleState.resumed) {
      if (_active) return;
      _active = true;
      _attempts = 0;
      // back after the session ran out (or after a background launch): the screen on show is the
      // first view of the new session
      if (_current != null && _on && (_unsent || _expired(_now()))) {
        _showScreen(_unsent ? _unsentProps : {r'$resumed': true});
      }
      if (_queue.isNotEmpty) _schedule();
    } else if (_active) {
      // inactive, hidden, paused or detached
      _active = false;
      _timer?.cancel();
      _timer = null;
      // best effort: the OS may suspend the app before this finishes. What is stored is sent at
      // the next launch with the same uuids.
      if (_ready) {
        _save(true);
        if (_queue.isNotEmpty && _on) _send();
      }
    }
  }

  // ---- consent: tracking starts at init unless requireConsent; then nothing is captured or
  // written before grant. A revoke is remembered on the device either way.

  void _begin() {
    _state = _State.notRequired;
    if (_anon.isEmpty) _anon = uuid();
    _save();
  }

  void grant(String? method, String? policyVersion) {
    if (_state == _State.granted) return;
    _state = _State.granted;
    _optout = false;
    if (_anon.isEmpty) _anon = uuid();
    final pv = policyVersion == null ? null : text(policyVersion, 64);
    if (_granted != (pv ?? '')) {
      _granted = pv ?? '';
      _emit(r'$consent', {
        r'$state': 'granted',
        r'$method': const ['banner', 'settings', 'api', 'cmp'].contains(method)
            ? method
            : 'api',
        r'$policy_version': pv,
        r'$purposes': ['analytics'],
      });
    }
    final p = _pendingUser;
    _pendingUser = null;
    if (p != null) _setUser(p.$1, p.$2, p.$3);
    if (_current != null) _showScreen({});
    _save();
    _schedule();
  }

  void revoke() {
    _state = _State.denied;
    _optout = true;
    _timer?.cancel();
    _timer = null;
    _queue = [];
    _sending = [];
    _anon = _sid = '';
    _user = _account = _granted = null;
    _pendingUser = null;
    _wipe();
  }

  // ---- identity

  void _setUser(String id, String? acct, Ev t) {
    // user switch: never link two users
    if (_user != null && _user != id) reset();
    _account = acct;
    // the same user: traits alone, as $set, never a second $identify
    var first = false;
    if (_user != id) {
      _user = id;
      t[r'$anon_id'] = _anon;
      first = true;
    }
    if (t.isNotEmpty) return _emit(first ? r'$identify' : r'$set', t);
    _save();
  }

  void identify(Object userId, Object? account, String? email, String? name,
      String? phone, Map<String, Object?>? traits) {
    final own = [_anon, _sid];
    final id = validId(userId, own);
    final acct = account == null ? null : validId(account, own);
    if (id == null || (account != null && acct == null)) {
      return _warn('identify: ID refused (personal data shape or placeholder)');
    }
    final t = clean(traits);
    // email, name and phone are passed on purpose: sent as given, checked on the server, never an
    // identity key
    for (final (k, v) in [('email', email), ('name', name), ('phone', phone)]) {
      t.remove(k);
      if (v != null && v.length <= 256) t['\$$k'] = v;
    }
    if (_on) {
      _setUser(id, acct, t);
    } else if (_state == _State.pending) {
      _pendingUser = (id, acct, t);
    }
  }

  // Logout: new anon_id and session, user and account forgotten. Queued events keep their ids.
  void reset() {
    _pendingUser = null;
    if (!_on) return;
    _anon = uuid();
    _user = _account = null;
    _sid = '';
    _save();
  }

  // ---- init

  void init(String publicKey, String? apiHost, bool requireConsent) {
    if (_started) return;
    // A secret key in an app is a leaked credential: refused loudly, in every build.
    if (publicKey.startsWith('sk_')) {
      return _warn('refused a secret key. Use your project ID.', true);
    }
    final host =
        (apiHost ?? 'https://in.datacub.to').replaceAll(RegExp(r'/+$'), '');
    if (!_keyRe.hasMatch(publicKey) ||
        RegExp(r'^[a-z]+://[^/]*@', caseSensitive: false).hasMatch(host) ||
        !_hostRe.hasMatch('$host/')) {
      return _warn('init: expected a project ID and an https apiHost', true);
    }
    if (kIsWeb || (_platform != 'ios' && _platform != 'android')) {
      return _warn('init: ${kIsWeb ? 'web' : _platform} is not supported; '
          'datacub for Flutter runs on Android and iOS (on the web use @datacub/web)');
    }
    _started = true;
    _key = publicKey;
    _endpoint = '$host/v1/batch';
    final binding = WidgetsFlutterBinding.ensureInitialized();
    // null before the first lifecycle change; only a known background is passive
    final s = binding.lifecycleState;
    _active = s == null || s == AppLifecycleState.resumed;
    binding.addObserver(this);
    _loaded = _start().catchError((_) {}).then((_) {
      _ready = true;
      if (_optout) {
        _state = _State.denied;
      } else if (!requireConsent) {
        _begin();
      }
      for (final f in _early.toList()) {
        _guard(f);
      }
      _early.clear();
      if (_state == _State.pending) {
        _warn(
            'consent pending: nothing is stored or sent until Datacub.consent.grant()');
      }
    });
  }

  Future<void> _start() async {
    Map<Object?, Object?> info = const {};
    try {
      info =
          await channel.invokeMapMethod<Object?, Object?>('info') ?? const {};
    } catch (_) {
      _warn(
          'native part missing: stop the app and run it again (a hot restart does not load '
          'plugins)',
          true);
    }
    String? v(Object? x) =>
        x is String && x.isNotEmpty && !badText(x) ? cut(x, 64) : null;
    final id = info['id'];
    _appId = id is String && _appIdRe.hasMatch(id) ? id : null;
    final dir = info['dir'];
    if (dir is String && dir.isNotEmpty) _path = '$dir/$_file';
    _context = _device(v(info['os']), v(info['version']), v(info['build']));
    await _load();
  }

  Ev _device(String? os, String? version, String? build) {
    final d = PlatformDispatcher.instance;
    var locale = '';
    try {
      locale = d.locale.toLanguageTag();
    } catch (_) {}
    var tablet = false;
    try {
      final view = d.views.first;
      final size = view.physicalSize / view.devicePixelRatio;
      // 600 points on the short side is where Android and iPad layouts call a device a tablet
      tablet = size.shortestSide >= 600;
    } catch (_) {}
    return {
      'locale': cut(locale, 35),
      'platform': _platform,
      'os_version': cut(os ?? '', 32),
      'device_class': tablet ? 'tablet' : 'mobile',
      'app_version': version,
      'app_build': build,
    };
  }

  // Calls before init, or before storage has loaded, wait in order: up to 100 tracking calls, and
  // grant, revoke and reset always (a revoke must never be lost to a full buffer).
  void run(void Function() f, {bool always = false}) {
    _guard(() {
      if (_ready) {
        f();
      } else if (_early.length < 100 || always) {
        _early.add(f);
      }
    });
  }

  /// Stops timers and the lifecycle listener (Datacub.debugReset).
  void dispose() {
    _timer?.cancel();
    _saveTimer?.cancel();
    if (_started) WidgetsBinding.instance.removeObserver(this);
  }

  @visibleForTesting
  Future<void> get loaded => _loaded;

  @visibleForTesting
  List<Ev> get queued => [..._sending, ..._queue];
}
