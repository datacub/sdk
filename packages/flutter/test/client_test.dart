import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:datacub/datacub.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

import 'harness.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  HttpOverrides.global =
      null; // flutter_test answers every request with 400; these tests use a real server
  late Ingest ingest;
  late Directory dir;
  File state() => File('${dir.path}/datacub_state.json');
  Map<String, dynamic> stored() =>
      jsonDecode(state().readAsStringSync()) as Map<String, dynamic>;

  setUp(() async {
    Datacub.debugReset();
    ingest = Ingest();
    await ingest.start();
    dir = setUpPlatform();
  });
  tearDown(() async {
    Datacub.debugReset();
    await ingest.stop();
  });

  test('track and flush send one app batch the server accepts', () async {
    await startSdk(ingest);
    Datacub.track('signup_completed',
        {'plan': 'pro', 'note': 'mail me at a@b.co', 'password': 'x'});
    await Datacub.flush();
    expect(ingest.batches, hasLength(1));
    final b = ingest.batches.single;
    expect(b['api_key'], 'abcd1234');
    expect(b['app_id'], 'to.datacub.example');
    final e = ingest.events.single;
    expect(e['event'], 'signup_completed');
    expect(e['consent_state'], 'not_required');
    expect(e['persistence'], 'storage');
    expect(e['properties'],
        {'plan': 'pro', 'note': 'mail me at [redacted]', r'$dropped_count': 2});
    expect(e['context'], containsPair('platform', 'android'));
    expect(e['context'], containsPair('os_version', '14'));
    expect(e['context'], containsPair('app_version', '1.2.0'));
    expect(e['context'], containsPair('app_build', '42'));
    expect(stored()['q'], isEmpty);
  });

  test('calls before init wait and run in order', () async {
    Datacub.track('first');
    Datacub.screen('Home');
    await startSdk(ingest);
    await Datacub.flush();
    expect(ingest.events.map((e) => e['event']), ['first', r'$screen']);
    expect(ingest.events.map((e) => e['seq']), [0, 1]);
  });

  test('screens: ids templated, previous screen, repeats ignored', () async {
    await startSdk(ingest);
    Datacub.screen('Home');
    Datacub.screen('Home?ref=push');
    Datacub.screen('Product/4512', {'tab': 'reviews'});
    Datacub.screen('Product/4512#reviews');
    Datacub.track('added_to_cart');
    await Datacub.flush();
    final ev = ingest.events;
    expect(
        ev.map((e) => e['event']), [r'$screen', r'$screen', 'added_to_cart']);
    expect((ev[0]['context'] as Map)['screen'], 'Home');
    expect((ev[1]['context'] as Map)['screen'], 'Product/:id');
    expect(ev[1]['properties'], {'tab': 'reviews', r'$prev_screen': 'Home'});
    expect((ev[2]['context'] as Map)['screen'], 'Product/:id');
  });

  test('identify, traits, user switch and reset', () async {
    await startSdk(ingest);
    Datacub.track('before');
    Datacub.identify('u_1',
        email: 'a@b.co',
        name: 'Sara',
        account: 'org_9',
        traits: {'plan': 'pro'});
    Datacub.identify('u_1', traits: {'plan': 'team'});
    Datacub.identify('u_1');
    Datacub.identify('u_2');
    Datacub.reset();
    Datacub.track('after');
    Datacub.identify('a@b.co'); // refused: an email is not an id
    await Datacub.flush();
    final ev = ingest.events;
    expect(ev.map((e) => e['event']),
        ['before', r'$identify', r'$set', r'$identify', 'after']);
    final anon = ev[0]['anon_id'];
    expect(ev[1]['user_id'], 'u_1');
    expect(ev[1]['account_id'], 'org_9');
    expect(ev[1]['properties'], {
      'plan': 'pro',
      r'$email': 'a@b.co',
      r'$name': 'Sara',
      r'$anon_id': anon
    });
    expect(ev[2]['properties'], {'plan': 'team'});
    // a different user never shares the first one's anonymous id
    expect(ev[3]['anon_id'], isNot(anon));
    expect(ev[3]['user_id'], 'u_2');
    expect(ev[4]['user_id'], isNull);
    expect(ev[4]['anon_id'], isNot(ev[3]['anon_id']));
  });

  test('ids, session and unsent events survive a restart', () async {
    ingest.status = 503;
    await startSdk(ingest);
    Datacub.identify('u_1');
    Datacub.track('offline');
    await Datacub.flush();
    expect(ingest.batches, hasLength(1)); // tried once, kept
    final anon = ingest.events.first['anon_id'];
    final session = ingest.events.first['session_id'];

    Datacub.debugReset(); // the app is killed
    ingest.batches.clear();
    ingest.status = 200;
    await startSdk(ingest);
    Datacub.track('online');
    await Datacub.flush();
    final ev = ingest.events;
    expect(ev.map((e) => e['event']), [r'$identify', 'offline', 'online']);
    expect(ev.map((e) => e['anon_id']).toSet(), {anon});
    expect(ev.map((e) => e['session_id']).toSet(), {session});
    expect(ev.last['user_id'], 'u_1');
  });

  test('a corrupt state file is ignored, never trusted', () async {
    state()
        .writeAsStringSync('{"a":"not-a-uuid","u":"x","q":[1,{"bad":true}]}');
    await startSdk(ingest);
    Datacub.track('x');
    await Datacub.flush();
    expect(ingest.events.single['user_id'], isNull);
    expect(ingest.batches.single['dropped'], 2);
  });

  test('a refused key stops sending, the queue stays stored', () async {
    ingest.status = 401;
    await startSdk(ingest);
    Datacub.track('a');
    await Datacub.flush();
    Datacub.track('b');
    await Datacub.flush();
    expect(ingest.batches, hasLength(1));
    expect((stored()['q'] as List), hasLength(1));
  });

  test('a 4xx a retry cannot fix drops the batch and counts it', () async {
    ingest.status = 400;
    await startSdk(ingest);
    Datacub.track('a');
    await Datacub.flush();
    ingest.status = 200;
    Datacub.track('b');
    await Datacub.flush();
    expect(ingest.batches.last['dropped'], 1);
  });

  test('rotate_anon_id: a deleted install starts over', () async {
    ingest.body = '{"accepted":1,"directives":["rotate_anon_id"]}';
    await startSdk(ingest);
    Datacub.identify('u_1');
    await Datacub.flush();
    ingest.body = '{}';
    Datacub.track('x');
    await Datacub.flush();
    final ev = ingest.events;
    expect(ev.last['anon_id'], isNot(ev.first['anon_id']));
    expect(ev.last['user_id'], isNull);
  });

  test('20 queued events send at once; fewer wait for the timer', () async {
    await startSdk(ingest);
    for (var i = 0; i < 19; i++) {
      Datacub.track('e');
    }
    await Future<void>.delayed(const Duration(milliseconds: 200));
    expect(ingest.batches, isEmpty);
    Datacub.track('e');
    await until(() => ingest.events.length == 20);
  });

  test('leaving the foreground sends and stores at once', () async {
    await startSdk(ingest);
    Datacub.track('a');
    TestWidgetsFlutterBinding.instance
        .handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    await until(() => ingest.events.length == 1);
    TestWidgetsFlutterBinding.instance
        .handleAppLifecycleStateChanged(AppLifecycleState.resumed);
  });

  group('consent required', () {
    test('nothing is stored or sent before grant; grant records consent once',
        () async {
      await startSdk(ingest, requireConsent: true);
      Datacub.track('before');
      Datacub.identify('u_1');
      Datacub.screen('Home');
      await Datacub.flush();
      expect(ingest.batches, isEmpty);
      expect(state().existsSync(), isFalse);

      Datacub.consent
          .grant(method: ConsentMethod.banner, policyVersion: '2026-11');
      await Datacub.flush();
      expect(ingest.events.map((e) => e['event']),
          [r'$consent', r'$identify', r'$screen']);
      expect(ingest.events.first['properties'], {
        r'$state': 'granted',
        r'$method': 'banner',
        r'$policy_version': '2026-11',
        r'$purposes': ['analytics'],
      });
      expect(ingest.events.map((e) => e['consent_state']).toSet(), {'granted'});

      // the next launch grants again: no second $consent
      Datacub.debugReset();
      ingest.batches.clear();
      await startSdk(ingest, requireConsent: true);
      Datacub.consent
          .grant(method: ConsentMethod.banner, policyVersion: '2026-11');
      Datacub.track('x');
      await Datacub.flush();
      expect(ingest.events.map((e) => e['event']), ['x']);
    });

    test('revoke deletes the queue and is remembered', () async {
      ingest.status = 503;
      await startSdk(ingest);
      Datacub.track('queued');
      Datacub.consent.revoke();
      await Datacub.flush();
      await Future<void>.delayed(const Duration(milliseconds: 50));
      expect(state().readAsStringSync(), '{"o":1}');

      Datacub.debugReset();
      ingest.status = 200;
      ingest.batches.clear();
      await startSdk(ingest);
      Datacub.track('after_restart');
      await Datacub.flush();
      expect(ingest.batches, isEmpty);
    });
  });

  group('refuses to start', () {
    for (final (key, host) in [
      (
        ['sk', 'live', 'a' * 24].join('_'),
        null
      ), // a secret key, built so scanners skip it
      ('not a key', null),
      ('abcd1234', 'http://example.com'),
      ('abcd1234', 'https://user@example.com'),
    ]) {
      test('$key $host', () async {
        Datacub.init(key, apiHost: host);
        Datacub.track('x');
        await Datacub.flush();
        expect(ingest.batches, isEmpty);
      });
    }

    test('on a platform other than Android and iOS', () async {
      setUpPlatform(platform: 'linux');
      await startSdk(ingest);
      Datacub.track('x');
      await Datacub.flush();
      expect(ingest.batches, isEmpty);
    });
  });

  test('without the native part: events still flow, in memory', () async {
    setUpPlatform(native: false);
    await startSdk(ingest);
    Datacub.track('x');
    await Datacub.flush();
    final e = ingest.events.single;
    expect(e['persistence'], 'memory');
    expect(ingest.batches.single.containsKey('app_id'), isFalse);
  });

  test('route names never carry a query or fragment', () async {
    await startSdk(ingest);
    Datacub.screen('/reset?token=Ab12Cd34Ef56Gh78&email=sara@example.sa');
    Datacub.screen('/profile#name=Sara');
    Datacub.screen('?q=x');
    await Datacub.flush();
    expect(ingest.events.map((e) => (e['context'] as Map)['screen']),
        ['/reset', '/profile']);
  });

  testWidgets(
      'popUntil and a deep initial route send only the screen that settles',
      (tester) async {
    await tester.runAsync(() => startSdk(ingest));
    final nav = GlobalKey<NavigatorState>();
    await tester.pumpWidget(Directionality(
      textDirection: TextDirection.ltr,
      child: Navigator(
        key: nav,
        observers: [DatacubObserver()],
        initialRoute: '/a/b',
        onGenerateRoute: (s) => PageRouteBuilder(
            settings: s, pageBuilder: (_, __, ___) => Text('${s.name}')),
      ),
    ));
    await tester.pumpAndSettle();
    for (final r in ['/cart', '/checkout', '/done']) {
      unawaited(nav.currentState!.pushNamed(r));
      await tester.pumpAndSettle();
    }
    nav.currentState!.popUntil((r) => r.settings.name == '/a/b');
    await tester.pumpAndSettle();
    await tester.runAsync(Datacub.flush);
    expect(ingest.events.map((e) => (e['context'] as Map)['screen']),
        ['/a/b', '/cart', '/checkout', '/done', '/a/b']);
  });

  testWidgets('DatacubObserver sends named page routes, not dialogs',
      (tester) async {
    await tester.runAsync(() => startSdk(ingest));
    final nav = GlobalKey<NavigatorState>();
    Route<void> page(RouteSettings s) => PageRouteBuilder(
        settings: s, pageBuilder: (_, __, ___) => Text('${s.name}'));
    await tester.pumpWidget(Directionality(
      textDirection: TextDirection.ltr,
      child: Navigator(
        key: nav,
        observers: [DatacubObserver()],
        initialRoute: 'Home',
        onGenerateRoute: page,
      ),
    ));
    unawaited(nav.currentState!.pushNamed('Product/:id'));
    await tester.pumpAndSettle();
    unawaited(nav.currentState!.push(RawDialogRoute<void>(
        pageBuilder: (_, __, ___) => const Text('dialog'))));
    await tester.pumpAndSettle();
    nav.currentState!.pop();
    await tester.pumpAndSettle();
    nav.currentState!.pop();
    await tester.pumpAndSettle();
    await tester.runAsync(Datacub.flush);
    expect(
      ingest.events.map((e) => (e['context'] as Map)['screen']),
      ['Home', 'Product/:id', 'Home'],
    );
  });
}
