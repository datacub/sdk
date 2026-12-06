import 'package:datacub/datacub.dart';
import 'package:flutter/material.dart'; // ignore: deprecated_member_use

void main() {
  // Your project ID from datacub. Start the SDK once, before runApp.
  Datacub.init(
    const String.fromEnvironment(
      'DATACUB_PROJECT_ID',
      defaultValue: 'abcd1234',
    ),
  );
  runApp(const ExampleApp());
}

class ExampleApp extends StatelessWidget {
  const ExampleApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'datacub example',
      // a screen view each time a named route comes to the front
      navigatorObservers: [DatacubObserver()],
      initialRoute: 'Home',
      routes: {
        'Home': (_) => const HomeScreen(),
        'Product/:id': (_) => const ProductScreen(),
      },
    );
  }
}

class HomeScreen extends StatelessWidget {
  const HomeScreen({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Home')),
      body: Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          spacing: 12,
          children: [
            FilledButton(
              onPressed: () => Navigator.pushNamed(context, 'Product/:id'),
              child: const Text('Open a product'),
            ),
            FilledButton(
              // after login: your own user ID, never an email
              onPressed: () => Datacub.identify(
                'user_42',
                email: 'sara@example.com',
                name: 'Sara',
              ),
              child: const Text('Log in'),
            ),
            FilledButton(
              onPressed: Datacub.reset,
              child: const Text('Log out'),
            ),
          ],
        ),
      ),
    );
  }
}

class ProductScreen extends StatelessWidget {
  const ProductScreen({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Product')),
      body: Center(
        child: FilledButton(
          onPressed: () => Datacub.track('added_to_cart', {
            'price': 149.5,
            'currency': 'SAR',
          }),
          child: const Text('Add to cart'),
        ),
      ),
    );
  }
}
