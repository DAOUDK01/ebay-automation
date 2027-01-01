/// The Hub's server: the same one, and the same logins, as the website.
library;

import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/http.dart' as http;

/// Another address is only for tests: `flutter build apk --dart-define=HUB_URL=http://localhost:3100`
const hubUrl = String.fromEnvironment('HUB_URL', defaultValue: 'https://web-production-1fc100b9.up.railway.app');

typedef J = Map<String, dynamic>;

extension JX on J {
  String s(String k) => this[k]?.toString() ?? '';
  num n(String k) => this[k] is num ? this[k] as num : 0;
  bool b(String k) => this[k] == true;
  J m(String k) => this[k] is Map ? (this[k] as Map).cast<String, dynamic>() : {};
  List<J> l(String k) => [for (final x in (this[k] as List? ?? const [])) (x as Map).cast<String, dynamic>()];
  List<String> ss(String k) => [for (final x in (this[k] as List? ?? const [])) '$x'];
}

class ApiError implements Exception {
  ApiError(this.status, this.message);

  /// 0: no answer from the server
  final int status;
  final String message;
  @override
  String toString() => message;
}

/// Where the sign-in is kept (Android's encrypted storage).
abstract class TokenStore {
  Future<String?> read();
  Future<void> write(String? token);
}

class SecureTokenStore implements TokenStore {
  static const _storage = FlutterSecureStorage();
  @override
  Future<String?> read() async {
    try {
      return await _storage.read(key: 'session');
    } catch (_) {
      return null; // unreadable after a restore to another phone: sign in again
    }
  }

  @override
  Future<void> write(String? token) => token == null ? _storage.delete(key: 'session') : _storage.write(key: 'session', value: token);
}

class Me {
  Me(J u) : id = u.s('id'), name = u.s('name'), email = u.s('email'), admin = u.s('role') == 'admin';
  final String id, name, email;
  final bool admin;
}

class Api extends ChangeNotifier {
  Api({http.Client? client, TokenStore? store}) : _http = client ?? http.Client(), _store = store ?? SecureTokenStore();
  final http.Client _http;
  final TokenStore _store;

  String? token;
  Me? me;

  /// Why the person has to sign in again, for the sign-in page.
  String ended = '';

  /// The last answer per address: pages open at once and then refresh.
  final cache = <String, J>{};

  /// Signed in from last time? Throws when the server can't be reached.
  Future<void> restore() async {
    token ??= await _store.read();
    if (token == null) return;
    me = Me((await get('/auth/me')).m('user'));
    notifyListeners();
  }

  Future<void> login(String email, String password) async {
    final r = await _send('POST', '/auth/login', {'email': email, 'password': password});
    // the website keeps this in a cookie; the server takes the same value in a header
    final found = RegExp(r'eo_token=([^;,\s]+)').firstMatch(r.headers['set-cookie'] ?? '');
    if (found == null) throw ApiError(0, 'The server did not sign you in. Try again.');
    token = found[1];
    await _store.write(token);
    cache.clear();
    ended = '';
    me = Me(_body(r).m('user'));
    notifyListeners();
  }

  Future<void> logout([String why = '']) async {
    token = null;
    me = null;
    ended = why;
    cache.clear();
    await _store.write(null);
    notifyListeners();
  }

  Future<J> get(String path) async => cache[path] = _body(await _send('GET', path));
  Future<J> post(String path, [J? body]) async => _body(await _send('POST', path, body ?? {}));
  Future<J> delete(String path) async => _body(await _send('DELETE', path));
  Future<J> patch(String path, J body) async => _body(await _send('PATCH', path, body));

  J _body(http.Response r) {
    final v = r.body.isEmpty ? null : jsonDecode(utf8.decode(r.bodyBytes));
    return v is Map ? v.cast<String, dynamic>() : {};
  }

  Future<http.Response> _send(String method, String path, [J? body]) async {
    final used = token;
    final http.Response r;
    try {
      final q = http.Request(method, Uri.parse('$hubUrl/api$path'));
      q.headers['User-Agent'] = 'PartsBazar360Hub/1.0 (Android; Mobile)';
      if (used != null) q.headers['Authorization'] = 'Bearer $used';
      if (body != null) {
        q.headers['Content-Type'] = 'application/json';
        q.body = jsonEncode(body);
      }
      // the AI reads stock and chats before it answers: that can take a while
      r = await http.Response.fromStream(await _http.send(q).timeout(const Duration(seconds: 120)));
    } on ApiError {
      rethrow;
    } catch (_) {
      throw ApiError(0, 'No connection to the Hub. Check your internet and try again.');
    }
    if (r.statusCode < 400) return r;
    var message = '';
    try {
      message = _body(r).s('error');
    } catch (_) {
      /* not from our server */
    }
    if (message.isEmpty) message = 'The Hub could not do this (${r.statusCode}). Try again in a minute.';
    if (r.statusCode == 401 && used != null && used == token) await logout('Please sign in again.');
    throw ApiError(r.statusCode, message);
  }
}

var api = Api();

String q(Map<String, String> params) => Uri(queryParameters: params).query;
