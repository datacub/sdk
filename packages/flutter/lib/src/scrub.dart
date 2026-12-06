// Client-side privacy floor, the same rules as the web and React Native SDKs (scrub.ts). The
// ingestion service repeats every rule; this copy exists so most sensitive values never leave the
// device. Dart has no Unicode normaliser, so keys and names are checked as written; the server
// normalises and checks them again.

/// Redactions and drops since the last event; sent as $dropped_count, never with the values.
int tally = 0;

// Arabic-Indic, Persian and fullwidth digits all end in 0..9 in their low nibble.
final _otherDigits = RegExp('[\u0660-\u0669\u06f0-\u06f9\uff10-\uff19]');
String toAscii(String s) =>
    s.replaceAllMapped(_otherDigits, (m) => '${m[0]!.codeUnitAt(0) & 15}');

// Characters people put inside numbers to hide them from a regex: spaces, dots, slashes, dashes,
// zero-width and bidi marks.
const _sep =
    r'\s./()ـ\u066b\u066c\u2010-\u2015\u200b-\u200f\u061c\u202a-\u202e\u2066-\u2069\ufeff-';
final _sepRe = RegExp('[$_sep]');

String digitsOnly(String s) => toAscii(s).replaceAll(_sepRe, '');

// UUIDs first (kept: ids, not personal data), then secrets, emails, JWTs, digit runs with
// separators inside (national ID, Iqama, mobile, card, IBAN) and long runs (keys, base64 blobs).
final _detect = RegExp(
  r'\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|bearer\s+\S{16,}|AKIA[0-9A-Z]{16}|xox[abprs]-[\w-]+|PRIVATE KEY|[^\s@]{1,64}@[^\s@]{1,253}\.[^\s@]{2,}|eyJ[\w-]+\.[\w-]+\.[\w-]*|\d(?:[' +
      _sep +
      r']*\d){8,}|[\w+/=]{32,}',
  caseSensitive: false,
);
final _uuidStart = RegExp(r'^[0-9a-f]{8}-', caseSensitive: false);

/// Redacts what looks like personal data or a secret. Detection runs on a digit-normalised copy of
/// the same length, so the rest of the string is kept as written.
String scrub(String s) {
  final out = StringBuffer();
  var i = 0;
  for (final m in _detect.allMatches(toAscii(s))) {
    final hit = m[0]!;
    if (hit.length == 36 && _uuidStart.hasMatch(hit)) continue;
    out
      ..write(s.substring(i, m.start))
      ..write('[redacted]');
    i = m.end;
    tally++;
  }
  out.write(s.substring(i));
  return out.toString();
}

final _space = RegExp(r'\s+');

/// Cut in UTF-16 units, as the server counts, never leaving half a surrogate pair.
String cut(String v, int max) {
  if (v.length > max) v = v.substring(0, max);
  if (v.isNotEmpty) {
    final c = v.codeUnitAt(v.length - 1);
    if (c >= 0xd800 && c <= 0xdbff) v = v.substring(0, v.length - 1);
  }
  return v;
}

/// A customer string: free text of at most 11 words and 256 characters, the detectors, a cut.
String text(String v, [int max = 1024]) {
  if (v.length > 256 || v.trim().split(_space).length > 11) {
    tally++;
    return '[redacted]';
  }
  return cut(scrub(v), max);
}

final _bad = RegExp(
    '[\u0000-\u001f\u007f-\u009f\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]');
bool badText(String s) => _bad.hasMatch(s);

// Property keys: a subset of the server's key classifier. Every key dropped here is blocked there.
final _blocked = RegExp(
    r'(?:passw(?:or)?d|passcode|pwd|pin|pincode|otp|otpcode|onetimecode|mfacode|2facode|tfacode|smscode|secretkey|privatekey|authcode|verificationcode|securitycode|resetcode|cvv|cvc|cardnumber|ccnumber|creditcard|pan|iban|iqama|hawiya|nationalid|nid|idnumber|ssn|token|authorization|secret|apikey|sessionid|cookie|jwt|bearer|csrf|xsrf|passport|كلمهالمرور|كلمهالسر|الرمزالسري|الرقمالسري|رمزالتحقق|رقمالهويه|الهويهالوطنيه|الاقامه|البطاقه|الايبان)$');
final _ordinary = RegExp(
    r'^(?:japan|span|timespan|lifespan|wingspan|saucepan|spin|chopin|android)$');
final _secretWord = RegExp(
    r'^(?:password|passwd|pwd|passcode|otp|pin|secret|iqama|ssn|cvv|cvc|iban)$');
final _marks = RegExp(r'[\p{M}ـ]', unicode: true);
final _wordBreak = RegExp(r'(\p{Ll})(?=\p{Lu})|(\p{N}+)', unicode: true);
final _nonWord = RegExp(r'[^\p{L}\p{N}]+', unicode: true);
final _number = RegExp(r'^\p{N}+$', unicode: true);
final _proto = RegExp(r'^(?:__proto__|constructor|prototype)$');
final _reservedTop = RegExp(
    r'^(?:\$|(?:distinct_id|person_id|project_id|timestamp|uuid|ip|api_key)$)');

// What NFKD does to the keys that matter, without a Unicode table: fullwidth letters, long s,
// Latin accents and Arabic hamza forms fold to their base letter.
const _accents = {
  'a': 'àáâãäåā',
  'c': 'çć',
  'e': 'èéêëē',
  'i': 'ìíîïī',
  'n': 'ñń',
  'o': 'òóôõöō',
  's': 'ſśš',
  'u': 'ùúûüū',
  'y': 'ýÿ',
  'z': 'źżž',
  'ا': 'أإآٱ',
  'و': 'ؤ',
  'ي': 'ئ',
};
final _foldMap = {
  for (final e in _accents.entries)
    for (final c in e.value.split('')) ...{
      c: e.key,
      c.toUpperCase(): e.key.toUpperCase()
    }
};
String _fold(String k) {
  final b = StringBuffer();
  for (final r in k.runes) {
    final c = String.fromCharCode(r);
    b.write(r >= 0xff01 && r <= 0xff5e
        ? String.fromCharCode(r - 0xfee0)
        : _foldMap[c] ?? c);
  }
  return b.toString();
}

bool badKey(String k, bool top) {
  if (k.isEmpty ||
      k.runes.length > 200 ||
      k.contains('.') ||
      badText(k) ||
      _proto.hasMatch(k) ||
      (top && _reservedTop.hasMatch(k))) {
    return true;
  }
  final w = _fold(k)
      .replaceAll(_marks, '')
      .replaceAll('ة', 'ه')
      .replaceAll('ى', 'ي')
      .replaceAllMapped(_wordBreak, (m) => '${m[1] ?? ''} ${m[2] ?? ''} ')
      .toLowerCase()
      .split(_nonWord)
      .where((x) => x.isNotEmpty)
      .toList();
  while (w.length > 1 && _number.hasMatch(w.last)) {
    w.removeLast();
  }
  return (_blocked.hasMatch(w.join()) &&
          !(w.isNotEmpty && _ordinary.hasMatch(w.last))) ||
      w.any(_secretWord.hasMatch);
}

const _drop = Object();

Object? _clean(Object? v, int depth) {
  if (v is String) return text(v);
  if (v is num) {
    if (!v.isFinite) return _drop;
    // only whole numbers can be phone, ID or card numbers; prices and coordinates pass
    if (v is int || (v.abs() < 1e21 && v == v.truncateToDouble())) {
      final s = v is int ? '$v' : v.toInt().toString();
      if (scrub(s) != s) return '[redacted]';
    }
    return v;
  }
  if (v is bool || v == null) return v;
  if (v is DateTime) return v.toUtc().toIso8601String();
  if (depth > 2) {
    return v is Iterable || v is Map ? '[depth]' : _drop;
  }
  if (v is Iterable) {
    return [
      for (final x in v.take(100))
        if (_clean(x, depth + 1) case final c when !identical(c, _drop)) c
    ];
  }
  if (v is Map) {
    final out = <String, Object?>{};
    for (final e in v.entries.take(200)) {
      if (e.key is! String) continue;
      final k = (e.key as String).trim();
      if (badKey(k, depth == 0)) {
        tally++;
      } else {
        final c = _clean(e.value, depth + 1);
        if (!identical(c, _drop)) out[k] = c;
      }
    }
    return out;
  }
  return _drop; // anything that is not data: a widget, a function, a class instance
}

/// Event properties: strings, numbers, booleans, null, DateTime, lists and maps of those, three
/// levels deep at most. Everything else is dropped.
Map<String, Object?> clean(Map<String, Object?>? p) {
  if (p == null) return {};
  return _clean(p, 0) as Map<String, Object?>;
}

final _uuid = RegExp(r'^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$',
    caseSensitive: false);
final _hex = RegExp(r'^[0-9a-f]{16,}$', caseSensitive: false);
final _tok = RegExp(r'^[\w-]{20,}$');

/// A path segment that looks like an id or personal data becomes its template.
String segment(String seg) {
  var d = seg;
  try {
    d = Uri.decodeComponent(seg);
  } catch (_) {}
  d = toAscii(d);
  final n = tally;
  if (scrub(d) != d) {
    tally = n + 1;
    return ':redacted';
  }
  if (_uuid.hasMatch(d)) return ':uuid';
  if (_hex.hasMatch(d)) return d.length == 24 ? ':id' : ':hash';
  if (_tok.hasMatch(d) &&
      d.contains(RegExp(r'\d')) &&
      d.contains(RegExp('[a-z]')) &&
      d.contains(RegExp('[A-Z]'))) {
    return ':token';
  }
  final digits = d.replaceAll(RegExp(r'\D'), '').length;
  return digits > 0 &&
          (digits == d.length || (digits > 3 && digits * 2 >= d.length))
      ? ':id'
      : seg;
}

final _idLike =
    RegExp(r'[0-9a-f]{8}-[0-9a-f]{4}-|[0-9a-f]{16}|@', caseSensitive: false);
final _sixDigits = RegExp(r'\d{6}');

/// Custom event names: no reserved prefix, control or bidi characters, nothing that looks like an
/// identifier. The name, or null when refused.
String? eventName(String name) {
  final n = name.trim();
  return n.isEmpty ||
          n.runes.length > 100 ||
          n.startsWith(r'$') ||
          badText(n) ||
          _idLike.hasMatch(n) ||
          _sixDigits.hasMatch(digitsOnly(n))
      ? null
      : n;
}

final _placeholder = RegExp(
    r'^(?:null|undefined|0|-1|anonymous|guest|\[object object\]|none|nan|false|true|user|test|unknown|not_authenticated|distinct_id|id)$',
    caseSensitive: false);
final _contact = RegExp(r'^(?:[12]\d{9}|(?:\+?966|00966|0)5\d{8}|\+\d{8,15})$');
final _card = RegExp(r'^[2-6]\d{14,15}$');

/// identify() and account IDs: never an email, phone, Saudi ID, card (Luhn) or JWT, never a
/// placeholder, never one of the SDK's own ids. Long numeric database IDs pass.
String? validId(Object? v, List<String> own) {
  if (v is num && v.isFinite) {
    v = v is double && v.abs() < 1e21 && v == v.truncateToDouble()
        ? '${v.toInt()}'
        : '$v';
  }
  if (v is! String) return null;
  final id = v.trim();
  final n = digitsOnly(id);
  var sum = 0;
  for (var i = 0; i < n.length; i++) {
    final x = n.codeUnitAt(n.length - 1 - i) - 48;
    sum += i.isOdd ? (x > 4 ? x * 2 - 9 : x * 2) : x;
  }
  return id.isEmpty ||
          id.runes.length > 128 ||
          _placeholder.hasMatch(id) ||
          badText(id) ||
          id.contains('@') ||
          id.startsWith('eyJ') ||
          _contact.hasMatch(n) ||
          (_card.hasMatch(n) && sum % 10 == 0) ||
          own.contains(id)
      ? null
      : id;
}
