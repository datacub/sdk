import 'dart:async';
import 'dart:convert';
import 'dart:io';

class Reply {
  const Reply(this.status, this.retryAfter, this.body);
  final int status;
  final String? retryAfter;
  final String body;
}

String get platform => Platform.operatingSystem;

Future<String?> readFile(String path) async {
  final f = File(path);
  return await f.exists() ? f.readAsString() : null;
}

// Write a sibling and rename it over the old file: a kill mid-write never leaves half a file.
Future<void> writeFile(String path, String data) async {
  final tmp = File('$path.tmp');
  await tmp.writeAsString(data, flush: true);
  await tmp.rename(path);
}

final _http = HttpClient()
  ..connectionTimeout = const Duration(seconds: 10)
  ..idleTimeout = const Duration(seconds: 15)
  ..userAgent = null;

/// One POST, 10 seconds in all. Throws on any network failure.
Future<Reply> post(String url, String body) async {
  final bytes = utf8.encode(body);
  Future<Reply> go() async {
    final req = await _http.postUrl(Uri.parse(url));
    req.headers.contentType = ContentType.json;
    req.contentLength = bytes.length;
    req.add(bytes);
    final res = await req.close();
    final text = await res.transform(utf8.decoder).join();
    return Reply(res.statusCode, res.headers.value('retry-after'), text);
  }

  return go().timeout(const Duration(seconds: 10));
}
