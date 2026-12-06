// Web and any platform without dart:io: the SDK stays off (use @datacub/web on the web).
class Reply {
  const Reply(this.status, this.retryAfter, this.body);
  final int status;
  final String? retryAfter;
  final String body;
}

String get platform => 'web';
Future<String?> readFile(String path) async => null;
Future<void> writeFile(String path, String data) async =>
    throw UnsupportedError('no file system');
Future<Reply> post(String url, String body) async =>
    throw UnsupportedError('no network');
