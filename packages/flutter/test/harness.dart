import 'dart:convert';
import 'dart:io';

import 'package:datacub/datacub.dart';
import 'package:datacub/src/client.dart' as client;
import 'package:flutter_test/flutter_test.dart';

/// A local ingestion server that records every batch and answers what the test says.
class Ingest {
  late HttpServer _server;
  final batches = <Map<String, dynamic>>[];
  int status = 200;
  String body = '{"accepted":1}';
  Map<String, String> headers = {};

  String get host => 'http://127.0.0.1:${_server.port}';
  List<Map<String, dynamic>> get events => [
        for (final b in batches)
          ...(b['events'] as List).cast<Map<String, dynamic>>()
      ];

  Future<void> start() async {
    _server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    _server.listen((req) async {
      final raw = await utf8.decoder.bind(req).join();
      final b = jsonDecode(raw) as Map<String, dynamic>;
      expect(req.uri.path, '/v1/batch');
      expect(req.headers.contentType?.mimeType, 'application/json');
      checkBatch(b);
      batches.add(b);
      req.response.statusCode = status;
      headers.forEach(req.response.headers.set);
      req.response.write(body);
      await req.response.close();
    });
  }

  Future<void> stop() => _server.close(force: true);
}

/// The fake platform side: what the Android or iOS code would answer.
Directory setUpPlatform({String platform = 'android', bool native = true}) {
  final dir = Directory.systemTemp.createTempSync('datacub_test');
  client.debugPlatform = platform;
  TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
      .setMockMethodCallHandler(
    client.channel,
    native
        ? (call) async => {
              'id': 'to.datacub.example',
              'version': '1.2.0',
              'build': '42',
              'os': '14',
              'dir': dir.path,
            }
        : null,
  );
  return dir;
}

Future<void> startSdk(Ingest ingest,
    {bool requireConsent = false, String key = 'abcd1234'}) async {
  Datacub.init(key, apiHost: ingest.host, requireConsent: requireConsent);
  await Datacub.debugClient.loaded;
}

final _uuid4 = RegExp(
    r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$');
final _uuid7 = RegExp(
    r'^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$');
final _iso = RegExp(r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$');

/// The app batch shape the capture service accepts (packages/shared/src/envelope.ts appBatch),
/// checked key by key: strict objects, no extra keys.
void checkBatch(Map<String, dynamic> b) {
  expect(
      b.keys.toSet().difference(
          {'api_key', 'sent_at', 'lib', 'app_id', 'events', 'dropped'}),
      isEmpty);
  expect(
      b['api_key'],
      matches(
          RegExp(r'^(?:pk_(?:live|test)_[A-Za-z0-9]{24,48}|[a-z0-9]{8})$')));
  expect(b['sent_at'], matches(_iso));
  expect(b['lib'], {'name': '@datacub/flutter', 'version': packageVersion});
  if (b.containsKey('app_id')) {
    expect(b['app_id'], matches(RegExp(r'^[A-Za-z0-9_.-]{1,155}$')));
  }
  if (b.containsKey('dropped')) {
    expect(b['dropped'], isA<int>().having((n) => n, 'n', greaterThan(0)));
  }
  final events = b['events'] as List;
  expect(events.length, inInclusiveRange(1, 100));
  for (final e in events.cast<Map<String, dynamic>>()) {
    expect(e.keys.toSet(), {
      'uuid',
      'event',
      'ts',
      'anon_id',
      'user_id',
      'account_id',
      'session_id',
      'page_id',
      'seq',
      'consent_state',
      'persistence',
      'context',
      'properties',
    });
    expect(e['uuid'], matches(_uuid7));
    final name = e['event'] as String;
    expect(name.length, inInclusiveRange(1, 400));
    if (name.startsWith(r'$')) {
      expect([r'$screen', r'$identify', r'$set', r'$consent'], contains(name));
    }
    expect(e['ts'], matches(_iso));
    expect(e['anon_id'], matches(_uuid4));
    for (final k in ['user_id', 'account_id']) {
      expect(e[k] == null || (e[k] as String).length <= 128, isTrue);
    }
    expect(e['session_id'], matches(_uuid7));
    expect(e['page_id'], isNull);
    expect(e['seq'], isA<int>());
    expect(['granted', 'not_required'], contains(e['consent_state']));
    expect(['storage', 'memory'], contains(e['persistence']));
    final c = e['context'] as Map<String, dynamic>;
    expect(
        c.keys.toSet().difference({
          'screen',
          'locale',
          'platform',
          'os_version',
          'device_class',
          'app_version',
          'app_build'
        }),
        isEmpty);
    expect(['ios', 'android'], contains(c['platform']));
    expect(['mobile', 'tablet'], contains(c['device_class']));
    expect((c['locale'] as String).length, lessThanOrEqualTo(35));
    expect((c['os_version'] as String).length, lessThanOrEqualTo(32));
    if (c['screen'] != null) {
      expect((c['screen'] as String).length, lessThanOrEqualTo(200));
    }
    expect((e['properties'] as Map).length, lessThanOrEqualTo(201));
  }
}

/// Waits until [f] holds, or fails after [timeout].
Future<void> until(bool Function() f,
    {Duration timeout = const Duration(seconds: 5)}) async {
  final end = DateTime.now().add(timeout);
  while (!f()) {
    if (DateTime.now().isAfter(end)) fail('timed out');
    await Future<void>.delayed(const Duration(milliseconds: 10));
  }
}
