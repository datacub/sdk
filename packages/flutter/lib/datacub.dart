/// datacub product analytics for Flutter apps on Android and iOS.
///
/// ```dart
/// Datacub.init('YOUR_PROJECT_ID');
/// Datacub.track('signup_completed', {'plan': 'pro'});
/// ```
library;

import 'package:flutter/foundation.dart';

import 'src/client.dart';

export 'src/observer.dart' show DatacubObserver;
export 'src/version.dart' show packageVersion;

Client _client = Client();

/// How a person gave consent, sent with the `$consent` event.
enum ConsentMethod { banner, settings, api, cmp }

/// The datacub SDK. Every method is safe to call before [init] (calls wait for it, in order) and
/// none of them throws.
abstract final class Datacub {
  /// Starts the SDK. Call once, before `runApp`.
  ///
  /// [projectId] is your project ID from datacub (8 letters and digits) or a `pk_` key.
  /// [apiHost] is the ingestion origin or your proxy, default `https://in.datacub.to`.
  /// [requireConsent]: store and send nothing until [DatacubConsent.grant]. Default false, so
  /// tracking starts at once. Turn it on together with "Ask for consent first" in the project's
  /// settings.
  static void init(String projectId,
      {String? apiHost, bool requireConsent = false}) {
    try {
      _client.init(projectId, apiHost, requireConsent);
    } catch (_) {}
  }

  /// A custom event: what a person did, named in the past tense, `signup_completed`. Properties
  /// are strings, numbers, booleans, null, DateTime, and lists and maps of those.
  static void track(String event, [Map<String, Object?>? properties]) =>
      _client.run(() => _client.track(event, properties));

  /// A screen view. Use the route name or template (`Product/:id`), never what the screen shows.
  /// [DatacubObserver] calls this for you.
  static void screen(String name, [Map<String, Object?>? properties]) =>
      _client.run(() => _client.screen(name, properties));

  /// Links this install to your user ID after login. [email], [name] and [phone] are shown on the
  /// person's profile; [account] is an opaque workspace or organisation ID. Any other [traits]
  /// are user properties and pass the same privacy rules as [track] properties.
  static void identify(
    Object userId, {
    Object? account,
    String? email,
    String? name,
    String? phone,
    Map<String, Object?>? traits,
  }) =>
      _client.run(
          () => _client.identify(userId, account, email, name, phone, traits));

  /// At logout: a new anonymous ID and session; the user is forgotten on this device.
  static void reset() => _client.run(_client.reset, always: true);

  /// Sends what is queued now. Completes when done or when sending failed; never throws.
  static Future<void> flush() async {
    try {
      await _client.flush();
    } catch (_) {}
  }

  /// Consent, for projects that ask for it first (`requireConsent: true`).
  static const consent = DatacubConsent._();

  /// Replaces the SDK with a fresh one, for tests.
  @visibleForTesting
  static void debugReset() {
    _client.dispose();
    _client = Client();
  }

  @visibleForTesting
  static Client get debugClient => _client;
}

/// Consent controls, as `Datacub.consent`.
final class DatacubConsent {
  const DatacubConsent._();

  /// The person agreed: tracking starts and a `$consent` event records it once per
  /// [policyVersion] (your privacy notice version, at most 64 characters).
  void grant(
          {ConsentMethod method = ConsentMethod.api, String? policyVersion}) =>
      _client.run(() => _client.grant(method.name, policyVersion),
          always: true);

  /// The person withdrew: queued events are deleted, nothing more is sent, and the refusal is
  /// remembered on this device.
  void revoke() => _client.run(_client.revoke, always: true);
}
