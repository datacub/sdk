import 'dart:convert';
import 'dart:io';

import 'package:datacub/src/scrub.dart';
import 'package:flutter_test/flutter_test.dart';

// The same PII corpus as the web and React Native SDKs (generated there, copied here).
final _corpus =
    (jsonDecode(File('test/corpus/pii.json').readAsStringSync()) as List)
        .cast<Map<String, dynamic>>();

String _norm(String s) => toAscii(s).replaceAll(
    RegExp(
        '[\\s./()ـ٫٬\u2010-\u2015\u200b-\u200f\u061c\u202a-\u202e\u2066-\u2069\ufeff-]'),
    '');
bool _leaks(String s) =>
    RegExp(r'\d{9,}').hasMatch(_norm(s)) ||
    RegExp(r'[^\s@]+@[^\s@]+\.[^\s@]{2,}').hasMatch(s) ||
    RegExp(r'eyJ[\w-]{8,}').hasMatch(s) ||
    RegExp(r'AKIA[0-9A-Z]{16}|sk_(?:live|test)_\w{16,}|bearer\s+\S{16,}',
            caseSensitive: false)
        .hasMatch(s);

void main() {
  group('PII corpus', () {
    test('at least 300 cases',
        () => expect(_corpus.length, greaterThanOrEqualTo(300)));
    for (final c in _corpus) {
      test(c['id'] as String, () {
        final out = scrub(c['input'] as String);
        for (final s in (c['mustNotContain'] as List).cast<String>()) {
          expect(out, isNot(contains(s)));
        }
        for (final s in (c['mustContain'] as List).cast<String>()) {
          expect(out, contains(s));
        }
        if (c['kind'] != 'negative') expect(_leaks(out), isFalse);
        if (c['sdk'] != null) expect(out, c['sdk'] as String);
      });
    }
  });

  group('text', () {
    test('free text limits', () {
      expect(text('a b c d e f g h i j k'), 'a b c d e f g h i j k');
      expect(text('a b c d e f g h i j k l'), '[redacted]');
      expect(text('ك ' * 12), '[redacted]');
      expect(text('${'ab ' * 85}a'), '[redacted]');
      expect(text('x' * 257), '[redacted]');
      expect(text('é'), 'é');
    });

    test('cut at the limit in UTF-16 units, never splitting a surrogate pair',
        () {
      expect(text('ab-' * 50, 100), '${'ab-' * 33}a');
      expect(text('${'-' * 63}😀', 64), '-' * 63);
      expect(text('سَلَامٌ' * 20, 64), hasLength(64));
    });
  });

  group('clean', () {
    test('depth is capped at three levels', () {
      expect(
          clean({
            'a': {
              'b': {
                'c': {'d': 1}
              }
            }
          }),
          {
            'a': {
              'b': {'c': '[depth]'}
            }
          });
      expect(
          clean({
            'a': [
              [
                [1]
              ]
            ]
          }),
          {
            'a': [
              ['[depth]']
            ]
          });
    });

    test('200 keys and 100 array items', () {
      final out = clean({for (var i = 0; i < 250; i++) 'k$i': i});
      expect(out, hasLength(200));
      expect(out['k199'], 199);
      expect(out.containsKey('k200'), isFalse);
      expect(clean({'a': List.generate(150, (i) => i)}),
          {'a': List.generate(100, (i) => i)});
    });

    test('values that are not data are dropped', () {
      expect(
        clean({
          'nan': double.nan,
          'inf': double.infinity,
          'fn': () => 1,
          'obj': Object(),
          'set': {1},
          'arr': [1, double.nan, 'a', () => 1],
          'date': DateTime.utc(1970),
          'nul': null,
          'bool': false,
          'map': {'a': 1},
          'intKeys': {1: 'x'},
        }),
        {
          'set': [1],
          'arr': [1, 'a'],
          'date': '1970-01-01T00:00:00.000Z',
          'nul': null,
          'bool': false,
          'map': {'a': 1},
          'intKeys': <String, Object?>{},
        },
      );
    });

    test('numbers that are long digit runs are redacted; decimals pass', () {
      expect(
          clean({
            'a': 1012345678,
            'b': 149.5,
            'c': 12345678,
            'd': 1e21,
            'e': 1012345678.0
          }),
          {
            'a': '[redacted]',
            'b': 149.5,
            'c': 12345678,
            'd': 1e21,
            'e': '[redacted]'
          });
      final v = {'a': 0.1 + 0.2, 'b': 24.7135517, 'c': 12.345678901};
      expect(clean(v), v);
    });

    test('PII in nested values', () {
      tally = 0;
      expect(
        clean({
          'note': 'contact ahmed@example.com now',
          'ar': 'هويتي ١٠١٢٣٤٥٦٧٨',
          'list': [
            '0551234567',
            {'x': '4111 1111 1111 1111'}
          ],
        }),
        {
          'note': 'contact [redacted] now',
          'ar': 'هويتي [redacted]',
          'list': [
            '[redacted]',
            {'x': '[redacted]'}
          ],
        },
      );
      expect(tally, 4);
    });

    const blocked = [
      'password',
      'passwd',
      'pwd',
      'pin',
      'otp',
      'totp',
      'mfa_code',
      'cvv',
      'cvc',
      'card_number',
      'cardNumber',
      'pan',
      'iban',
      'iqama',
      'hawiya',
      'national_id',
      'nationalId',
      'nid',
      'id_number',
      'ssn',
      'token',
      'authorization',
      'secret',
      'apikey',
      'session_id',
      'cookie',
      'jwt',
      'bearer',
      'csrf',
      'xsrf',
      'passport',
      'user_password',
      'newPassword',
      'Card-Number',
      'access token',
      'X-CSRF',
      'refresh_token',
      'client secret',
      'customer_iban',
      'كلمة المرور',
      'الرقم السري',
      'رمز التحقق',
      'رقم الهوية',
      'الهوية الوطنية',
      'الإقامة',
      'رقم الإقامة',
      'رقم البطاقة',
      'الآيبان',
      'رقم_الآيبان',
      'userpin',
      'smsotp',
      'user:pin',
      'auth/otp',
      'p_w_d',
      '2fa_code',
      'password_confirm',
      'pin_number',
      'pin_code_length',
      'pin2',
      'dropin',
      'كلمـة_المرور',
      'كلمه_المرور',
      'كلمة_السر',
      'الرمز_السري',
      'رقم_الاقامة',
      'الاقامه',
      'رقم_الهويه',
      'الايبان',
      'رقم الهوية الوطنية',
      'كَلِمَة_المرور',
      'x-api-key',
      'cc_number',
      'credit_card',
      'private_key',
      'privateKey',
      'ｐａｓｓｗｏｒｄ',
      'paſſword',
      'pássword',
    ];
    const kept = [
      'shipping',
      'company',
      'spinner',
      'opinion',
      'napkin',
      'pumpkin',
      'open',
      'plan',
      'tokens',
      'token_count',
      'passwords_reset_count',
      'ip_country',
      'japan',
      'Span',
      'spin',
      'chopin',
      'visited_japan',
      'android',
      'my_timestamp',
      'الاسم',
      'المدينة',
      'page',
      'plan_name',
      'language',
      'token_usage',
      'said_no',
      'cookie_consent',
      'nonce_count',
      'opinion_poll',
    ];

    test('blocked keys, English and Arabic, at every depth', () {
      final v = {
        for (final k in [...blocked, ...kept]) k: 'v'
      };
      tally = 0;
      final out = clean({...v, 'nested': v});
      final expected = {for (final k in kept) k: 'v'};
      expect(out, {...expected, 'nested': expected});
      expect(tally, blocked.length * 2);
    });

    test('reserved keys only at the top level; malformed keys anywhere', () {
      const reserved = {
        r'$set': 1,
        r'$anything': 1,
        'distinct_id': 1,
        'person_id': 1,
        'project_id': 1,
        'timestamp': 1,
        'uuid': 1,
        'ip': 1,
        'api_key': 1,
      };
      final bad = {
        '': 1,
        ' ': 1,
        'a.b': 1,
        'x' * 201: 1,
        'a\u0000b': 1,
        '\u202eevil': 1
      };
      tally = 0;
      final out = clean({
        ...reserved,
        ...bad,
        ' plan ': 'pro',
        'nested': {...reserved, ...bad}
      });
      final nested = {...reserved}
        ..remove('api_key')
        ..remove('person_id');
      expect(out, {'plan': 'pro', 'nested': nested});
      expect(tally, 9 + 6 + 2 + 6);
    });
  });

  test('100 KB crafted values scan in well under a second', () {
    for (final v in [
      'a.' * 50000,
      'eyJa.' * 20000,
      'a@' * 50000,
      'x@${'a.' * 50000}'
    ]) {
      final t = Stopwatch()..start();
      scrub(v);
      expect(t.elapsedMilliseconds, lessThan(500));
    }
    expect(scrub('user.name+tag@example.co.uk'), '[redacted]');
  });

  group('segment', () {
    const cases = {
      'ahmed@example.com': ':redacted',
      'ahmed%40example.com': ':redacted',
      '1012345678': ':redacted',
      '0551234567': ':redacted',
      '%D9%A1%D9%A0%D9%A1%D9%A2%D9%A3%D9%A4%D9%A5%D9%A6%D9%A7%D9%A8':
          ':redacted',
      'SA0380000000608010167519': ':redacted',
      'product-123456789-red': ':redacted',
      '3f2b9c4e-8a1d-4e5f-b6c7-d8e9fa0b1c2d': ':uuid',
      '123e4567-e89b-12d3-a456-426614174000': ':uuid',
      '507f1f77bcf86cdabcdefabc': ':id',
      'deadbeefdeadbeefcafe': ':hash',
      'aB3dEfGhIjKlMnOpQrStUv': ':token',
      '42': ':id',
      '%D9%A4%D9%A2': ':id',
      '2026': ':id',
      'INV-2026-0045': ':id',
      'a1234': ':id',
      'order-12345': 'order-12345',
      'v2': 'v2',
      'abc123': 'abc123',
      'checkout': 'checkout',
      ':id': ':id',
      '%E0%A4%A': '%E0%A4%A',
    };
    cases.forEach(
        (seg, want) => test('$seg -> $want', () => expect(segment(seg), want)));
  });

  test('event names', () {
    for (final ok in [
      'signup_completed',
      'تم الشراء',
      'Order Placed',
      'step 12345'
    ]) {
      expect(eventName(ok), ok.trim());
    }
    for (final bad in [
      '',
      ' ',
      r'$screen',
      'x' * 101,
      'a\u0000b',
      'user_3f2b9c4e-8a1d-',
      'deadbeefdeadbeef',
      'ahmed@example.com',
      'order 123456',
      'order ١٢٣٤٥٦',
      'order 12 34 56',
    ]) {
      expect(eventName(bad), isNull, reason: bad);
    }
  });

  test('ids', () {
    for (final ok in [
      '42',
      'user_7',
      '1234567890123456789',
      'u-3f2b9c4e',
      'abc'
    ]) {
      expect(validId(ok, const []), ok);
    }
    expect(validId(42, const []), '42');
    expect(validId(42.0, const []), '42');
    for (final bad in <Object?>[
      null,
      '',
      'null',
      'anonymous',
      '0',
      'ahmed@example.com',
      '0551234567',
      '+966551234567',
      '1012345678',
      '4111111111111111',
      'eyJhbGciOi',
      'x' * 129,
      'own',
      true,
      double.nan,
    ]) {
      expect(validId(bad, const ['own']), isNull, reason: '$bad');
    }
  });
}
