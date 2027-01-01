import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'api.dart';
import 'screens/home.dart';
import 'ui.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  SystemChrome.setSystemUIOverlayStyle(const SystemUiOverlayStyle(statusBarColor: Colors.transparent, statusBarIconBrightness: Brightness.dark));
  runApp(const HubApp());
}

class HubApp extends StatelessWidget {
  const HubApp({super.key});
  @override
  Widget build(BuildContext context) => MaterialApp(
    title: 'PartsBazar360 Hub',
    debugShowCheckedModeBanner: false,
    theme: hubTheme(),
    scaffoldMessengerKey: messenger,
    home: const Gate(),
  );
}

/// The sign-in page, or the app for whoever is signed in.
class Gate extends StatefulWidget {
  const Gate({super.key});
  @override
  State<Gate> createState() => _GateState();
}

class _GateState extends State<Gate> {
  bool ready = false;
  String error = '';

  @override
  void initState() {
    super.initState();
    api.addListener(changed);
    start();
  }

  @override
  void dispose() {
    api.removeListener(changed);
    super.dispose();
  }

  void changed() {
    if (!mounted) return;
    // signed out: whatever page was open belongs to the person before
    if (api.me == null) Navigator.of(context).popUntil((r) => r.isFirst);
    setState(() {});
  }

  Future<void> start() async {
    setState(() {
      error = '';
      ready = false;
    });
    try {
      await api.restore();
    } on ApiError catch (e) {
      if (e.status != 401) error = e.message;
    }
    if (mounted) setState(() => ready = true);
  }

  @override
  Widget build(BuildContext context) {
    final me = api.me;
    if (me != null) return Home(key: ValueKey(me.id));
    if (!ready) return const Scaffold(body: Column(mainAxisAlignment: MainAxisAlignment.center, children: [Center(child: Logo()), loading]));
    if (error.isNotEmpty && api.token != null) return Scaffold(body: Blank('Could not reach the Hub', text: error, action: 'Try again', onTap: start));
    return const LoginPage();
  }
}

class Logo extends StatelessWidget {
  const Logo({super.key, this.size = 56});
  final double size;
  @override
  Widget build(BuildContext context) => Container(
    width: size,
    height: size,
    alignment: Alignment.center,
    decoration: BoxDecoration(color: C.brand, borderRadius: BorderRadius.circular(size * .26)),
    child: Text('PB', style: TextStyle(color: Colors.white, fontSize: size * .36, fontWeight: FontWeight.w700)),
  );
}

class LoginPage extends StatefulWidget {
  const LoginPage({super.key});
  @override
  State<LoginPage> createState() => _LoginPageState();
}

class _LoginPageState extends State<LoginPage> {
  final email = TextEditingController(), password = TextEditingController();
  bool busy = false, hidden = true;
  String error = api.ended;

  @override
  void dispose() {
    email.dispose();
    password.dispose();
    super.dispose();
  }

  Future<void> signIn() async {
    if (busy) return;
    if (email.text.trim().isEmpty || password.text.isEmpty) return setState(() => error = 'Enter your email and password.');
    FocusScope.of(context).unfocus();
    setState(() {
      busy = true;
      error = '';
    });
    try {
      await api.login(email.text.trim(), password.text);
      TextInput.finishAutofillContext();
    } on ApiError catch (e) {
      if (mounted) setState(() => error = e.message);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    body: SafeArea(
      child: Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(24),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 400),
            child: AutofillGroup(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  const Align(alignment: Alignment.centerLeft, child: Logo()),
                  const SizedBox(height: 20),
                  const Text('Sign in to PartsBazar360 Hub', style: T.h1),
                  const SizedBox(height: 4),
                  const Text('Use the same email and password as on the website.', style: T.small),
                  const SizedBox(height: 24),
                  if (error.isNotEmpty) Note(error, color: C.red),
                  TextField(
                    controller: email,
                    decoration: const InputDecoration(labelText: 'Email'),
                    keyboardType: TextInputType.emailAddress,
                    autocorrect: false,
                    autofillHints: const [AutofillHints.username],
                    textInputAction: TextInputAction.next,
                  ),
                  const SizedBox(height: 14),
                  TextField(
                    controller: password,
                    obscureText: hidden,
                    autofillHints: const [AutofillHints.password],
                    onSubmitted: (_) => signIn(),
                    decoration: InputDecoration(
                      labelText: 'Password',
                      suffixIcon: IconButton(
                        tooltip: hidden ? 'Show password' : 'Hide password',
                        icon: Icon(hidden ? Icons.visibility_outlined : Icons.visibility_off_outlined, size: 20),
                        onPressed: () => setState(() => hidden = !hidden),
                      ),
                    ),
                  ),
                  const SizedBox(height: 20),
                  FilledButton(
                    onPressed: busy ? null : signIn,
                    child: busy ? const SizedBox.square(dimension: 20, child: CircularProgressIndicator(strokeWidth: 2.4)) : const Text('Sign in'),
                  ),
                  const SizedBox(height: 16),
                  const Text('No login yet? Ask your admin.', style: T.small, textAlign: TextAlign.center),
                ],
              ),
            ),
          ),
        ),
      ),
    ),
  );
}
