import 'dart:async';

import 'package:flutter/widgets.dart';

import '../datacub.dart';

/// Sends a screen view each time a page route comes to the front.
///
/// ```dart
/// MaterialApp(navigatorObservers: [DatacubObserver()], ...)
/// GoRouter(observers: [DatacubObserver()], ...)
/// ```
///
/// The screen name is the route's name ([RouteSettings.name]): give your routes names, or use
/// [nameOf] to choose one. Routes without a name, dialogs and popups are not screens.
///
/// An observer watches one navigator. With go_router's `ShellRoute` or `StatefulShellRoute`
/// (bottom tabs), give each shell its own: `ShellRoute(observers: [DatacubObserver()], ...)`.
class DatacubObserver extends NavigatorObserver {
  DatacubObserver({this.nameOf});

  /// The screen name for a route, or null to skip it. Default: the name of a [PageRoute].
  final String? Function(Route<dynamic> route)? nameOf;

  bool _counts(Route<dynamic> route) => nameOf != null || route is PageRoute;

  // The route on top once the navigator settles: popUntil and a deep initial route change it
  // several times in one go, and only the last one is a screen someone saw.
  Route<dynamic>? _top;
  bool _queued = false;

  void _settle(Route<dynamic>? route) {
    _top = route;
    if (_queued) return;
    _queued = true;
    scheduleMicrotask(() {
      _queued = false;
      final r = _top;
      if (r == null) return;
      try {
        final name = nameOf != null ? nameOf!(r) : r.settings.name;
        if (name != null && name.isNotEmpty) Datacub.screen(name);
      } catch (_) {}
    });
  }

  @override
  void didPush(Route<dynamic> route, Route<dynamic>? previousRoute) {
    if (_counts(route)) _settle(route);
  }

  @override
  void didReplace({Route<dynamic>? newRoute, Route<dynamic>? oldRoute}) {
    if (newRoute != null && _counts(newRoute)) _settle(newRoute);
  }

  @override
  void didPop(Route<dynamic> route, Route<dynamic>? previousRoute) {
    // back to the screen underneath; a dialog closing over the same screen sends nothing new
    if (_counts(route) && previousRoute != null && _counts(previousRoute)) {
      _settle(previousRoute);
    }
  }
}
