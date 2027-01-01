/// A page of the website inside the app, already signed in. For the work that has no screen of its own here.
library;

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_android/webview_flutter_android.dart';

import 'api.dart';
import 'ui.dart';

void openWeb(BuildContext context, String path, String title) => go(context, WebPage(path, title));

/// eBay's own sign-in has to come back to this page; every other site opens in the phone's browser.
bool staysInside(Uri to) {
  final home = Uri.parse(hubUrl);
  if (to.scheme == 'about' || to.scheme == 'blob' || to.scheme == 'data') return true;
  if (to.scheme != 'https' && to.scheme != 'http') return false;
  return (to.host == home.host && to.port == home.port) || RegExp(r'^(auth2?|signin|accounts)\.ebay\.com$').hasMatch(to.host);
}

class WebPage extends StatefulWidget {
  const WebPage(this.path, this.title, {super.key});
  final String path, title;
  @override
  State<WebPage> createState() => _WebPageState();
}

class _WebPageState extends State<WebPage> {
  static const native = MethodChannel('hub/web');
  final web = WebViewController();
  int progress = 0;
  bool failed = false;
  String path = '';

  @override
  void initState() {
    super.initState();
    open();
  }

  Future<void> open() async {
    await web.setJavaScriptMode(JavaScriptMode.unrestricted);
    // the page asks for printing with window.print(), which Android's web view doesn't have
    await web.addJavaScriptChannel('HubPrint', onMessageReceived: (_) => printPage());
    // the website knows its app by this: no second phone line opens in here
    final agent = await web.getUserAgent() ?? '';
    await web.setUserAgent('$agent PartsBazar360HubApp/1.0');
    await (web.platform as AndroidWebViewController).setOnShowFileSelector((p) async {
      final files = await native.invokeListMethod<String>('files', {'many': p.mode == FileSelectorMode.openMultiple});
      return files ?? [];
    });
    await web.setNavigationDelegate(
      NavigationDelegate(
        onProgress: (p) => mounted ? setState(() => progress = p) : null,
        onPageStarted: (_) => web.runJavaScript('window.print = () => HubPrint.postMessage("")'),
        onUrlChange: (c) => mounted ? setState(() => path = Uri.tryParse(c.url ?? '')?.path ?? '') : null,
        onWebResourceError: (e) => mounted && (e.isForMainFrame ?? false) ? setState(() => failed = true) : null,
        onNavigationRequest: (r) {
          final to = Uri.tryParse(r.url);
          if (to == null) return NavigationDecision.prevent;
          if (to.path == '/login' && to.host == Uri.parse(hubUrl).host) {
            api.logout('Please sign in again.');
            return NavigationDecision.prevent;
          }
          if (staysInside(to)) return NavigationDecision.navigate;
          openOutside(r.url);
          return NavigationDecision.prevent;
        },
      ),
    );
    final cookies = WebViewCookieManager();
    await cookies.clearCookies();
    await cookies.setCookie(WebViewCookie(name: 'eo_token', value: api.token ?? '', domain: hubUrl, path: '/'));
    await web.loadRequest(Uri.parse('$hubUrl${widget.path}'));
  }

  Future<void> printPage() async {
    try {
      await native.invokeMethod<void>('print', {'view': (web.platform as AndroidWebViewController).webViewIdentifier, 'name': widget.title});
    } catch (_) {
      toast('Printing is not available on this phone.', error: true);
    }
  }

  @override
  Widget build(BuildContext context) => PopScope(
    canPop: false,
    onPopInvokedWithResult: (done, _) async {
      if (done) return;
      final nav = Navigator.of(context);
      if (await web.canGoBack()) return web.goBack();
      nav.pop();
    },
    child: Scaffold(
      appBar: AppBar(
        leading: IconButton(tooltip: 'Close', icon: const Icon(Icons.close), onPressed: () => Navigator.pop(context)),
        title: Text(widget.title),
        actions: [
          if (path.startsWith('/print/')) IconButton(tooltip: 'Print or save as PDF', icon: const Icon(Icons.print_outlined), onPressed: printPage),
          IconButton(
            tooltip: 'Reload',
            icon: const Icon(Icons.refresh),
            onPressed: () {
              setState(() => failed = false);
              web.reload();
            },
          ),
        ],
        bottom: progress < 100 ? PreferredSize(preferredSize: const Size.fromHeight(2), child: LinearProgressIndicator(value: progress / 100, minHeight: 2)) : null,
      ),
      body: SafeArea(
        child: failed
            ? Blank(
                'Could not open this page',
                text: 'Check your internet and try again.',
                action: 'Try again',
                onTap: () {
                  setState(() => failed = false);
                  web.reload();
                },
              )
            : WebViewWidget(controller: web),
      ),
    ),
  );
}
