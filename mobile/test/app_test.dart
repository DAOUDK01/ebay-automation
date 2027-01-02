import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:hub_app/api.dart';
import 'package:hub_app/main.dart';
import 'package:hub_app/screens/dashboard.dart';
import 'package:hub_app/screens/home.dart';
import 'package:hub_app/screens/quotes.dart';
import 'package:hub_app/screens/service.dart';
import 'package:hub_app/screens/team.dart';
import 'package:hub_app/util.dart';
import 'package:hub_app/web.dart';
import 'package:material_ui/material_ui.dart';

class Memory implements TokenStore {
  String? value;
  @override
  Future<String?> read() async => value;
  @override
  Future<void> write(String? token) async => value = token;
}

http.Response json(Object body, [int status = 200, Map<String, String> headers = const {}]) =>
    http.Response.bytes(utf8.encode(jsonEncode(body)), status, headers: {'content-type': 'application/json', ...headers});

void main() {
  const sara = {'user': {'id': '1', 'name': 'Sara', 'email': 's@x.test', 'role': 'wati'}};

  test('sign in keeps the session, sends it along, and ends it when the server refuses it', () async {
    final store = Memory();
    final sent = <String?>[];
    var valid = true;
    final a = Api(
      store: store,
      client: MockClient((r) async {
        sent.add(r.headers['authorization']);
        if (r.url.path == '/api/auth/login') {
          return (jsonDecode(r.body) as Map)['password'] == 'right' ? json(sara, 200, {'set-cookie': 'eo_token=abc.def; Max-Age=604800; Path=/; HttpOnly'}) : json({'error': 'Wrong email or password'}, 401);
        }
        return valid ? json({...sara, 'text': 'عربي'}) : json({'error': 'Sign in'}, 401);
      }),
    );
    await expectLater(a.login('s@x.test', 'wrong'), throwsA(isA<ApiError>().having((e) => e.message, 'message', 'Wrong email or password')));
    expect(a.me, isNull);
    await a.login('s@x.test', 'right');
    expect([a.me!.name, a.me!.admin, store.value], ['Sara', false, 'abc.def']);
    expect((await a.get('/leads')).s('text'), 'عربي');
    expect(sent.last, 'Bearer abc.def');

    valid = false;
    await expectLater(a.get('/leads'), throwsA(isA<ApiError>()));
    expect([a.me, a.token, store.value, a.cache.length], [null, null, null, 0]);
  });

  test('no internet: says so and stays signed in', () async {
    final a = Api(store: Memory()..value = 't', client: MockClient((_) async => throw http.ClientException('offline')));
    await expectLater(a.restore(), throwsA(isA<ApiError>().having((e) => e.status, 'status', 0)));
    expect(a.token, 't');
  });

  test('members get no admin sections', () {
    final member = sectionsOf(false).map((s) => s.label);
    expect(member, isNot(contains('Service')));
    expect(member, isNot(contains('Team')));
    expect(sectionsOf(true).map((s) => s.label), containsAll(['Service', 'Team']));
  });

  test('a chat: older messages first, what came in since stays', () {
    final own = [
      {'_id': 'b', 'body': 'b', 'read': true},
      {'_id': 'c', 'body': 'c', 'read': false},
    ];
    final all = wholeChat(own, [
      {'_id': 'a', 'body': 'a', 'read': true},
      {'_id': 'b', 'body': '', 'read': false},
    ]);
    expect(all.map((m) => '${m['body']}${m['read']}'), ['atrue', 'btrue', 'cfalse']);
    expect(wholeChat(own, null), own);
  });

  test('times are Pakistan times; money as on the website', () {
    expect(clock('2026-12-31T12:02:00Z'), '5:02 PM');
    expect(clock('2026-12-31T19:05:00Z'), '12:05 AM');
    expect(dayLabel('2026-12-31'), 'Thu, Dec 31');
    expect(duration(425), '7 h 05 min');
    expect([money(1234567.5), money(9, 'AED'), money(-3, 'KWD'), money(null)], [r'$1,234,567.50', 'AED 9.00', '-KWD 3.000', '—']);
  });

  test('only the Hub and eBay sign-in stay inside the app', () {
    expect(staysInside(Uri.parse('$hubUrl/quotes/1')), isTrue);
    expect(staysInside(Uri.parse('https://auth.ebay.com/oauth2/authorize')), isTrue);
    for (final u in ['https://www.ebay.com/itm/1', 'https://auth.ebay.com.evil.test/', 'tel:+971', 'https://wa.me/1', 'http://${Uri.parse(hubUrl).host}/']) {
      expect(staysInside(Uri.parse(u)), isFalse, reason: u);
    }
  });

  test("a quotation's WhatsApp text", () {
    final text = quoteMessage(
      {
        'number': 'QT-1',
        'currency': 'USD',
        'customer': {'name': 'Omar'},
        'vehicle': {'year': '2020', 'make': 'Lexus', 'model': 'RX 350'},
        'items': [
          {'description': 'Headlight', 'partNumber': '81145', 'brand': '', 'condition': 'Used', 'conditionType': '', 'warranty': 'No warranty', 'qty': 2},
        ],
        'totals': {'lines': [{'gross': 470}], 'total': 470},
        'vatMode': 'none',
        'vatRate': 5,
        'delivery': {'method': 'ship', 'cost': 0},
        'payment': {'method': 'cod', 'link': ''},
        'validityDays': 3,
      },
      {'brand': 'PB', 'phone': '1'},
    );
    expect(text, contains('*Quotation QT-1* for your 2020 Lexus RX 350:'));
    expect(text, contains('1. *Headlight* x2\n   Part no. 81145 · Used\n   USD 470.00'));
    expect(text, contains('Delivery: free\n*Total: USD 470.00*\nPayment: cash on delivery'));
  });

  testWidgets('sign-in page: asks for both fields, shows what the server says', (t) async {
    api = Api(store: Memory(), client: MockClient((_) async => json({'error': 'Wrong email or password'}, 401)));
    await t.pumpWidget(const HubApp());
    await t.pumpAndSettle();
    await t.tap(find.text('Sign in'));
    await t.pump();
    expect(find.text('Enter your email and password.'), findsOneWidget);
    await t.enterText(find.byType(TextField).first, 'a@b.test');
    await t.enterText(find.byType(TextField).last, 'nope');
    await t.tap(find.text('Sign in'));
    await t.pumpAndSettle();
    expect(find.text('Wrong email or password'), findsOneWidget);
  });

  testWidgets('admin: the AI cost is one small card, and a person shows where phone and computer are', (t) async {
    final now = DateTime.now().toUtc();
    String ago(int min) => now.subtract(Duration(minutes: min)).toIso8601String();
    api = Api(
      store: Memory()..value = 'x',
      client: MockClient(
        (r) async => json(switch (r.url.path) {
          '/api/auth/me' => {'user': {'id': '9', 'name': 'Boss', 'email': 'b@x.test', 'role': 'admin'}},
          '/api/dashboard/ai' => {'totalUsd': 12.4, 'calls': 812},
          '/api/team' => {
            'wati': {'connected': true},
            'unplaced': [],
            'shifts': [
              {
                'key': 'morning',
                'people': [
                  {
                    'name': 'Ataullah', 'status': 'active', 'codes': ['AT'], 'periods': [{'in': ago(60)}], 'wati': {'state': 'working'},
                    'places': {'phone': {'lat': 31.5, 'lng': 74.3, 'accuracy': 12, 'at': ago(3)}, 'computer': {'error': 'denied', 'errorAt': ago(9)}},
                  },
                ],
              },
            ],
          },
          _ => {'shift': null},
        }),
      ),
    );
    await api.restore();
    t.view.physicalSize = const Size(1080, 2400);
    t.view.devicePixelRatio = 2.6;
    addTearDown(t.view.reset);
    await t.pumpWidget(MaterialApp(home: Scaffold(body: ListView(children: const [AiTile()]))));
    await t.pump(const Duration(milliseconds: 50));
    expect(find.text(r'$12.40'), findsOneWidget);
    expect(find.text('812 answers'), findsOneWidget);

    await t.pumpWidget(const MaterialApp(home: Scaffold(body: TeamPage())));
    await t.pump(const Duration(milliseconds: 50));
    await t.tap(find.text('Ataullah').first);
    await t.pump(const Duration(milliseconds: 500));
    expect(find.textContaining('within 12 m'), findsOneWidget);
    expect(find.textContaining('Location blocked'), findsOneWidget);
    expect(find.text('AT'), findsOneWidget);
    expect(t.takeException(), isNull);
    await t.pumpWidget(const SizedBox());
  });
}
