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
class DatacubObserver extends NavigatorObserver {
  DatacubObserver({this.nameOf});

  /// The screen name for a route, or null to skip it. Default: the name of a [PageRoute].
  final String? Function(Route<dynamic> route)? nameOf;

  void _show(Route<dynamic>? route) {
    if (route == null) return;
    try {
      final name = nameOf != null
          ? nameOf!(route)
          : route is PageRoute
              ? route.settings.name
              : null;
      if (name != null && name.isNotEmpty) Datacub.screen(name);
    } catch (_) {}
  }

  @override
  void didPush(Route<dynamic> route, Route<dynamic>? previousRoute) {
    super.didPush(route, previousRoute);
    _show(route);
  }

  @override
  void didReplace({Route<dynamic>? newRoute, Route<dynamic>? oldRoute}) {
    super.didReplace(newRoute: newRoute, oldRoute: oldRoute);
    _show(newRoute);
  }

  @override
  void didPop(Route<dynamic> route, Route<dynamic>? previousRoute) {
    super.didPop(route, previousRoute);
    // back to the screen underneath; a dialog closing over the same screen sends nothing new
    if (route is PageRoute || nameOf != null) _show(previousRoute);
  }
}
