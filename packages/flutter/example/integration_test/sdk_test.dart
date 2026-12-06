// The SDK on a real Android emulator or iOS simulator: the native part, the state file, the
// lifecycle and real HTTP, against an ingestion server running inside the app.
import 'dart:convert';
import 'dart:io';

import 'package:datacub/datacub.dart';
import 'package:datacub_example/main.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();
  HttpOverrides.global = null;

  testWidgets(
    'screens, events and identity reach the server with the app context',
    (t) async {
      final batches = <Map<String, dynamic>>[];
      final server = (await t.runAsync(
        () => HttpServer.bind(InternetAddress.loopbackIPv4, 0),
      ))!;
      server.listen((req) async {
        batches.add(
          jsonDecode(await utf8.decoder.bind(req).join())
              as Map<String, dynamic>,
        );
        req.response.write('{"accepted":1}');
        await req.response.close();
      });

      Datacub.init('abcd1234', apiHost: 'http://127.0.0.1:${server.port}');
      await t.pumpWidget(const ExampleApp());
      await t.pumpAndSettle();
      await t.tap(find.text('Open a product'));
      await t.pumpAndSettle();
      await t.tap(find.text('Add to cart'));
      await t.pageBack();
      await t.pumpAndSettle();
      await t.tap(find.text('Log in'));
      await t.pump();
      await t.runAsync(Datacub.flush);

      final events = [
        for (final b in batches)
          ...(b['events'] as List).cast<Map<String, dynamic>>(),
      ];
      expect(events.map((e) => e['event']), [
        r'$screen',
        r'$screen',
        'added_to_cart',
        r'$screen',
        r'$identify',
      ]);
      expect(events.map((e) => (e['context'] as Map)['screen']), [
        'Home',
        'Product/:id',
        'Product/:id',
        'Home',
        'Home',
      ]);
      expect(events[2]['properties'], {'price': 149.5, 'currency': 'SAR'});
      expect(
        events[4]['properties'],
        containsPair(r'$email', 'sara@example.com'),
      );

      final b = batches.first;
      expect(b['lib'], {'name': '@datacub/flutter', 'version': packageVersion});
      expect(
        b['app_id'],
        Platform.isIOS
            ? 'to.datacub.datacubExample'
            : 'to.datacub.datacub_example',
      );
      final c = events.first['context'] as Map<String, dynamic>;
      expect(c['platform'], Platform.operatingSystem);
      expect(c['app_version'], '1.0.0');
      expect(c['app_build'], '1');
      expect(c['os_version'], isNotEmpty);
      expect(c['locale'], isNotEmpty);
      expect(events.first['persistence'], 'storage');

      // the state is in the app's private, not backed up folder
      final info = await t.runAsync(
        () =>
            const MethodChannel('to.datacub.flutter')
                .invokeMapMethod<String, Object?>('info'),
      );
      final state = File('${info!['dir']}/datacub_state.json');
      expect(state.existsSync(), isTrue);
      final stored =
          jsonDecode(state.readAsStringSync()) as Map<String, dynamic>;
      expect(stored['a'], events.first['anon_id']);
      expect(stored['u'], 'user_42');
      expect(stored['q'], isEmpty);
      await t.runAsync(() => server.close(force: true));
    },
  );
}
