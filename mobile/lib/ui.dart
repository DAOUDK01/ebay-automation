/// Small building blocks shared by every page.
library;

import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import 'api.dart';

abstract final class C {
  static const brand = Color(0xFF4F46E5);
  static const ink = Color(0xFF0F172A);
  static const text = Color(0xFF334155);
  static const soft = Color(0xFF64748B);
  static const line = Color(0xFFE2E8F0);
  static const page = Color(0xFFF8FAFC);
  static const green = Color(0xFF047857);
  static const amber = Color(0xFFB45309);
  static const red = Color(0xFFBE123C);
  static const blue = Color(0xFF0369A1);
}

ThemeData hubTheme() {
  final scheme = ColorScheme.fromSeed(seedColor: C.brand, primary: C.brand, surface: Colors.white);
  OutlineInputBorder border(Color c, [double w = 1]) => OutlineInputBorder(borderRadius: BorderRadius.circular(10), borderSide: BorderSide(color: c, width: w));
  final shape = RoundedRectangleBorder(borderRadius: BorderRadius.circular(10));
  return ThemeData(
    colorScheme: scheme,
    scaffoldBackgroundColor: C.page,
    appBarTheme: const AppBarTheme(
      backgroundColor: Colors.white,
      surfaceTintColor: Colors.transparent,
      foregroundColor: C.ink,
      titleTextStyle: TextStyle(color: C.ink, fontSize: 18, fontWeight: FontWeight.w600),
      shape: Border(bottom: BorderSide(color: C.line)),
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: Colors.white,
      isDense: true,
      hintStyle: const TextStyle(color: Color(0xFF94A3B8)),
      contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 13),
      border: border(C.line),
      enabledBorder: border(C.line),
      focusedBorder: border(C.brand, 1.5),
    ),
    filledButtonTheme: FilledButtonThemeData(style: FilledButton.styleFrom(minimumSize: const Size(48, 46), shape: shape)),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(minimumSize: const Size(48, 44), shape: shape, foregroundColor: C.ink, backgroundColor: Colors.white, side: const BorderSide(color: Color(0xFFCBD5E1))),
    ),
    dialogTheme: const DialogThemeData(backgroundColor: Colors.white, surfaceTintColor: Colors.transparent),
    bottomSheetTheme: const BottomSheetThemeData(backgroundColor: Colors.white, surfaceTintColor: Colors.transparent),
    dividerTheme: const DividerThemeData(color: C.line, space: 1, thickness: 1),
    navigationBarTheme: const NavigationBarThemeData(backgroundColor: Colors.white, indicatorColor: Color(0xFFE0E7FF), height: 66),
    snackBarTheme: const SnackBarThemeData(behavior: SnackBarBehavior.floating, backgroundColor: C.ink),
  );
}

final messenger = GlobalKey<ScaffoldMessengerState>();

void toast(String text, {bool error = false}) => messenger.currentState
  ?..hideCurrentSnackBar()
  ..showSnackBar(SnackBar(content: Text(text), backgroundColor: error ? C.red : C.ink, duration: Duration(seconds: error ? 6 : 3)));

/// Runs something that talks to the server; says what went wrong. True: it worked.
Future<bool> attempt(Future<void> Function() work, {String? ok}) async {
  try {
    await work();
    if (ok != null) toast(ok);
    return true;
  } catch (e) {
    toast(e is ApiError ? e.message : 'That did not work. Try again.', error: true);
    return false;
  }
}

Future<bool> confirm(BuildContext context, String title, {String text = '', String yes = 'OK', bool danger = false}) async =>
    await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        title: Text(title, style: const TextStyle(fontSize: 18)),
        content: text.isEmpty ? null : SingleChildScrollView(child: Text(text)),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Cancel')),
          FilledButton(
            style: danger ? FilledButton.styleFrom(backgroundColor: C.red) : null,
            onPressed: () => Navigator.pop(c, true),
            child: Text(yes),
          ),
        ],
      ),
    ) ??
    false;

/// A list to choose from, at the bottom of the screen.
Future<K?> pick<K>(BuildContext context, String title, Map<K, String> options, {K? chosen}) => showModalBottomSheet<K>(
  context: context,
  isScrollControlled: true,
  showDragHandle: true,
  constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * .75),
  builder: (c) => SafeArea(
    child: Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(padding: const EdgeInsets.fromLTRB(20, 0, 20, 8), child: Text(title, style: T.h2)),
        Flexible(
          child: ListView(
            shrinkWrap: true,
            children: [
              for (final o in options.entries)
                ListTile(title: Text(o.value), trailing: o.key == chosen ? const Icon(Icons.check, color: C.brand) : null, onTap: () => Navigator.pop(c, o.key)),
            ],
          ),
        ),
      ],
    ),
  ),
);

Future<void> openOutside(String url) async {
  try {
    if (await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication)) return;
  } catch (_) {
    /* no app for it */
  }
  toast('No app on this phone can open this.', error: true);
}

Future<void> copy(String text) async {
  await Clipboard.setData(ClipboardData(text: text));
  toast('Copied');
}

void go(BuildContext context, Widget page) => Navigator.push(context, MaterialPageRoute<void>(builder: (_) => page));

abstract final class T {
  static const h1 = TextStyle(fontSize: 22, fontWeight: FontWeight.w600, color: C.ink);
  static const h2 = TextStyle(fontSize: 16, fontWeight: FontWeight.w600, color: C.ink);
  static const name = TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: C.ink);
  static const body = TextStyle(fontSize: 14, color: C.text, height: 1.35);
  static const small = TextStyle(fontSize: 12.5, color: C.soft, height: 1.35);
}

class Panel extends StatelessWidget {
  const Panel({super.key, this.title, this.subtitle, this.action, this.onAction, this.flush = false, required this.child});
  final String? title, subtitle, action;
  final VoidCallback? onAction;

  /// rows go to the edges
  final bool flush;
  final Widget child;
  @override
  Widget build(BuildContext context) => Container(
    width: double.infinity,
    margin: const EdgeInsets.only(bottom: 14),
    clipBehavior: Clip.antiAlias,
    decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(14), border: Border.all(color: C.line)),
    child: Material(
      color: Colors.transparent,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (title != null)
            Padding(
              padding: EdgeInsets.fromLTRB(16, 14, action == null ? 16 : 6, flush ? 10 : 0),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(title!, style: T.h2),
                        if ((subtitle ?? '').isNotEmpty) Padding(padding: const EdgeInsets.only(top: 2), child: Text(subtitle!, style: T.small)),
                      ],
                    ),
                  ),
                  if (action != null) TextButton(style: TextButton.styleFrom(visualDensity: VisualDensity.compact), onPressed: onAction, child: Text(action!)),
                ],
              ),
            ),
          if (flush && title != null) const Divider(),
          flush ? child : Padding(padding: const EdgeInsets.all(16), child: child),
        ],
      ),
    ),
  );
}

/// Rows with a line between them.
class Rows extends StatelessWidget {
  const Rows(this.children, {super.key, this.empty = ''});
  final List<Widget> children;
  final String empty;
  @override
  Widget build(BuildContext context) => children.isEmpty
      ? Padding(padding: const EdgeInsets.all(16), child: Text(empty, style: T.small))
      : Column(
          children: [
            for (final (i, c) in children.indexed) ...[if (i > 0) const Divider(), c],
          ],
        );
}

class Tag extends StatelessWidget {
  const Tag(this.text, {super.key, this.color = C.soft});
  final String text;
  final Color color;

  /// the website's colour names
  static Color of(String name) => switch (name) {
    'green' => C.green,
    'yellow' => C.amber,
    'red' => C.red,
    'blue' => C.blue,
    'indigo' => C.brand,
    _ => C.soft,
  };
  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2.5),
    decoration: BoxDecoration(color: color.withValues(alpha: .1), borderRadius: BorderRadius.circular(20)),
    child: Text(text, style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600, color: color)),
  );
}

class Note extends StatelessWidget {
  const Note(this.text, {super.key, this.color = C.amber, this.action, this.onTap});
  final String text;
  final Color color;
  final String? action;
  final VoidCallback? onTap;
  @override
  Widget build(BuildContext context) => Container(
    width: double.infinity,
    margin: const EdgeInsets.only(bottom: 14),
    padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
    decoration: BoxDecoration(color: color.withValues(alpha: .07), borderRadius: BorderRadius.circular(12), border: Border.all(color: color.withValues(alpha: .25))),
    child: Row(
      children: [
        Expanded(child: Text(text, style: TextStyle(fontSize: 13.5, color: color, height: 1.35))),
        if (action != null) TextButton(onPressed: onTap, child: Text(action!)),
      ],
    ),
  );
}

class Blank extends StatelessWidget {
  const Blank(this.title, {super.key, this.text = '', this.action, this.onTap});
  final String title, text;
  final String? action;
  final VoidCallback? onTap;
  @override
  Widget build(BuildContext context) => Center(
    child: Padding(
      padding: const EdgeInsets.symmetric(horizontal: 32, vertical: 40),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(title, style: T.h2, textAlign: TextAlign.center),
          if (text.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 6), child: Text(text, style: T.small, textAlign: TextAlign.center)),
          if (action != null) Padding(padding: const EdgeInsets.only(top: 16), child: OutlinedButton(onPressed: onTap, child: Text(action!))),
        ],
      ),
    ),
  );
}

const loading = Center(child: Padding(padding: EdgeInsets.all(40), child: SizedBox.square(dimension: 26, child: CircularProgressIndicator(strokeWidth: 2.6))));

/// A button that shows it is working and can't be pressed twice.
class Act extends StatefulWidget {
  const Act(this.label, this.work, {super.key, this.icon, this.main = false, this.enabled = true, this.color});
  final String label;
  final Future<void> Function() work;
  final IconData? icon;
  final bool main, enabled;
  final Color? color;
  @override
  State<Act> createState() => _ActState();
}

class _ActState extends State<Act> {
  bool busy = false;
  Future<void> run() async {
    setState(() => busy = true);
    try {
      await widget.work();
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final on = busy || !widget.enabled ? null : run;
    final icon = busy
        ? const SizedBox.square(dimension: 16, child: CircularProgressIndicator(strokeWidth: 2))
        : widget.icon == null
        ? null
        : Icon(widget.icon, size: 18);
    final label = Text(widget.label, maxLines: 1, overflow: TextOverflow.ellipsis);
    return widget.main
        ? FilledButton.icon(style: widget.color == null ? null : FilledButton.styleFrom(backgroundColor: widget.color), onPressed: on, icon: icon, label: label)
        : OutlinedButton.icon(onPressed: on, icon: icon, label: label);
  }
}

/// A field that opens a list to choose from.
class Choice extends StatelessWidget {
  const Choice({super.key, required this.label, required this.value, required this.options, required this.onPick});
  final String label, value;
  final Map<String, String> options;
  final void Function(String) onPick;
  @override
  Widget build(BuildContext context) => InkWell(
    borderRadius: BorderRadius.circular(10),
    onTap: () async {
      final v = await pick(context, label, options, chosen: value);
      if (v != null && v != value) onPick(v);
    },
    child: InputDecorator(
      decoration: InputDecoration(labelText: label, suffixIcon: const Icon(Icons.expand_more, size: 20), suffixIconConstraints: const BoxConstraints(minWidth: 34)),
      child: Text(options[value] ?? value, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 14.5)),
    ),
  );
}

class SearchField extends StatefulWidget {
  const SearchField({super.key, required this.hint, required this.onSearch, this.initial = ''});
  final String hint, initial;
  final void Function(String) onSearch;
  @override
  State<SearchField> createState() => _SearchFieldState();
}

class _SearchFieldState extends State<SearchField> {
  late final text = TextEditingController(text: widget.initial);
  Timer? wait;
  @override
  void dispose() {
    wait?.cancel();
    text.dispose();
    super.dispose();
  }

  void changed(String v) {
    setState(() {});
    wait?.cancel();
    wait = Timer(const Duration(milliseconds: 450), () => widget.onSearch(v.trim()));
  }

  @override
  Widget build(BuildContext context) => TextField(
    controller: text,
    onChanged: changed,
    textInputAction: TextInputAction.search,
    decoration: InputDecoration(
      hintText: widget.hint,
      prefixIcon: const Icon(Icons.search, size: 20, color: C.soft),
      suffixIcon: text.text.isEmpty
          ? null
          : IconButton(
              tooltip: 'Clear',
              icon: const Icon(Icons.close, size: 18),
              onPressed: () {
                text.clear();
                changed('');
              },
            ),
    ),
  );
}

class Pager extends StatelessWidget {
  const Pager({super.key, required this.page, required this.pageSize, required this.total, required this.onPage});
  final num page, pageSize, total;
  final void Function(int) onPage;
  @override
  Widget build(BuildContext context) {
    final pages = pageSize == 0 ? 1 : (total / pageSize).ceil();
    if (pages <= 1) return const SizedBox(height: 8);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 8),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          IconButton(tooltip: 'Previous page', onPressed: page > 1 ? () => onPage(page.toInt() - 1) : null, icon: const Icon(Icons.chevron_left)),
          Text('Page $page of $pages', style: T.small),
          IconButton(tooltip: 'Next page', onPressed: page < pages ? () => onPage(page.toInt() + 1) : null, icon: const Icon(Icons.chevron_right)),
        ],
      ),
    );
  }
}

/// Shows what the server says at [path], and keeps it fresh while the page is on screen.
class Live extends StatefulWidget {
  const Live(this.path, {super.key, required this.builder, this.every = 60, this.inline = false, this.quiet = false});
  final String path;
  final Widget Function(BuildContext context, J data, LiveState live) builder;

  /// seconds between refreshes; 0 = only when opened or pulled
  final int every;

  /// part of a longer page: no pull-to-refresh of its own
  final bool inline;

  /// shows nothing while loading or when it fails
  final bool quiet;
  @override
  State<Live> createState() => LiveState();
}

class LiveState extends State<Live> with WidgetsBindingObserver {
  J? data;
  Object? error;
  Timer? timer;
  int asked = 0;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    data = api.cache[widget.path];
    reload();
    if (widget.every > 0) timer = Timer.periodic(Duration(seconds: widget.every), (_) => visible ? reload() : null);
  }

  bool get visible {
    final state = WidgetsBinding.instance.lifecycleState;
    return mounted && (state == null || state == AppLifecycleState.resumed) && (ModalRoute.of(context)?.isCurrent ?? true);
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && widget.every > 0) reload();
  }

  @override
  void didUpdateWidget(Live oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.path == widget.path) return;
    // another page or filter: the old rows stay until the new ones are here
    data = api.cache[widget.path] ?? data;
    reload();
  }

  @override
  void dispose() {
    timer?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  Future<void> reload() async {
    final mine = ++asked;
    final path = widget.path;
    try {
      final d = await api.get(path);
      if (mounted && mine == asked) {
        setState(() {
          data = d;
          error = null;
        });
      }
    } catch (e) {
      if (mounted && mine == asked) setState(() => error = e);
    }
  }

  /// The server already sent the new state with its answer.
  void put(J d) {
    asked++;
    api.cache[widget.path] = d;
    if (mounted) setState(() => data = d);
  }

  @override
  Widget build(BuildContext context) {
    final d = data;
    if (d == null) {
      if (widget.quiet) return const SizedBox.shrink();
      if (error == null) return loading;
      final said = error is ApiError ? '$error' : 'Something went wrong.';
      return widget.inline ? Note(said, action: 'Try again', onTap: reload) : Blank('Could not load this', text: said, action: 'Try again', onTap: reload);
    }
    final child = widget.builder(context, d, this);
    if (widget.inline) return child;
    return Column(
      children: [
        if (error != null)
          Padding(padding: const EdgeInsets.fromLTRB(14, 10, 14, 0), child: Note(error is ApiError ? '$error' : 'Could not refresh.', action: 'Try again', onTap: reload)),
        Expanded(child: RefreshIndicator(onRefresh: reload, child: child)),
      ],
    );
  }
}

/// A scrolling page that can always be pulled down to refresh.
class PageList extends StatelessWidget {
  const PageList(this.children, {super.key, this.padding = const EdgeInsets.fromLTRB(14, 14, 14, 24)});
  final List<Widget> children;
  final EdgeInsets padding;
  @override
  Widget build(BuildContext context) => ListView(physics: const AlwaysScrollableScrollPhysics(), keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag, padding: padding, children: children);
}
