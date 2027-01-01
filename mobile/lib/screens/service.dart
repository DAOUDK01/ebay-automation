import 'package:material_ui/material_ui.dart';

import '../api.dart';
import '../ui.dart';
import '../util.dart';
import '../web.dart';

/// Every eBay account with what waits there.
class ServicePage extends StatelessWidget {
  const ServicePage({super.key});
  @override
  Widget build(BuildContext context) => Live(
    '/service',
    every: 20,
    builder: (context, d, live) {
      final accounts = d.l('accounts');
      if (accounts.isEmpty) {
        return PageList([
          Blank('No account here yet', text: 'Connect your eBay accounts one by one. Each needs its own eBay sign-in, once.', action: 'Connect an account', onTap: () => openWeb(context, '/service', 'Customer Service')),
        ]);
      }
      return PageList([
        Padding(padding: const EdgeInsets.only(bottom: 12, left: 2), child: Text('${count(d.n('unread'), 'unread message')} in ${count(accounts.length, 'account')}', style: T.body)),
        for (final a in accounts) account(context, a),
        OutlinedButton.icon(onPressed: () => openWeb(context, '/service', 'Customer Service'), icon: const Icon(Icons.add, size: 18), label: const Text('Add or hide accounts')),
      ]);
    },
  );

  Widget account(BuildContext context, J a) {
    final id = a.s('id'), name = a.s('name');
    void chats([bool unread = false]) => go(context, ThreadsPage(storeId: id, name: name, unread: unread));
    Widget number(num n, String label, VoidCallback onTap, {bool strong = false}) => Expanded(
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 10, 8, 12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text('$n', style: TextStyle(fontSize: 22, fontWeight: FontWeight.w600, color: n == 0 ? C.soft : (strong ? C.brand : C.ink))),
              Text(label, style: T.small),
            ],
          ),
        ),
      ),
    );
    final broken = a['rejectedAt'] != null;
    return Panel(
      flush: true,
      child: Column(
        children: [
          ListTile(
            title: Text(name, style: T.name),
            subtitle: Text(
              broken
                  ? 'Reconnect needed'
                  : a.s('error').isNotEmpty
                  ? 'Last check failed'
                  : a['checkedAt'] == null
                  ? 'Reading messages…'
                  : joined([if (name != a.s('ebayUserId')) a.s('ebayUserId'), 'Checked ${timeAgo(a['checkedAt'])}']),
              style: broken || a.s('error').isNotEmpty ? T.small.copyWith(color: C.red) : T.small,
            ),
            trailing: const Icon(Icons.chevron_right, color: C.soft),
            onTap: chats,
          ),
          const Divider(),
          Row(
            children: [
              number(a.n('unread'), 'Unread', () => chats(a.n('unread') > 0), strong: true),
              number(a.n('toShip'), 'To ship', () => openWeb(context, '/stores/$id/orders', 'Orders')),
              number(a.n('returns'), 'Returns', () => openWeb(context, '/stores/$id/returns', 'Returns & cases')),
            ],
          ),
        ],
      ),
    );
  }
}

class ThreadsPage extends StatefulWidget {
  const ThreadsPage({super.key, required this.storeId, required this.name, this.unread = false});
  final String storeId, name;
  final bool unread;
  @override
  State<ThreadsPage> createState() => _ThreadsPageState();
}

class _ThreadsPageState extends State<ThreadsPage> {
  late bool unread = widget.unread;
  String search = '';
  int page = 1;
  final live = GlobalKey<LiveState>();

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: Text(widget.name),
      actions: [
        PopupMenuButton<(String, String)>(
          onSelected: (x) => openWeb(context, '/stores/${widget.storeId}${x.$1}', x.$2),
          itemBuilder: (_) => const [
            PopupMenuItem(value: ('/orders', 'Orders'), child: Text('Orders')),
            PopupMenuItem(value: ('/returns', 'Returns & cases'), child: Text('Returns & cases')),
            PopupMenuItem(value: ('/listings', 'Listings'), child: Text('Listings')),
            PopupMenuItem(value: ('/feedback', 'Feedback'), child: Text('Feedback')),
            PopupMenuItem(value: ('', 'Account'), child: Text('Account overview')),
          ],
        ),
      ],
    ),
    body: Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(14, 12, 14, 8),
          child: SearchField(
            hint: 'Search buyer, item or text',
            onSearch: (v) => setState(() {
              search = v;
              page = 1;
            }),
          ),
        ),
        Expanded(
          child: Live(
            '/stores/${widget.storeId}/messages/threads?${q({'unread': unread ? '1' : '', 'q': search, 'page': '$page'})}',
            key: live,
            every: 20,
            builder: (context, d, _) {
              final items = d.l('items');
              return PageList(padding: const EdgeInsets.fromLTRB(14, 0, 14, 24), [
                Row(
                  children: [
                    for (final on in [false, true])
                      Padding(
                        padding: const EdgeInsets.only(right: 8, bottom: 8),
                        child: ChoiceChip(
                          label: Text(on ? 'Unread (${d.n('unreadThreads')})' : 'All'),
                          selected: unread == on,
                          onSelected: (_) => setState(() {
                            unread = on;
                            page = 1;
                          }),
                        ),
                      ),
                  ],
                ),
                if (items.isEmpty)
                  Blank(unread ? 'All caught up' : 'No messages', text: unread ? 'No unread buyer messages.' : 'Buyer messages appear here after the next check.')
                else
                  Panel(flush: true, child: Rows([for (final t in items) row(t)])),
                Pager(page: d.n('page'), pageSize: d.n('pageSize'), total: d.n('total'), onPage: (p) => setState(() => page = p)),
              ]);
            },
          ),
        ),
      ],
    ),
  );

  Widget row(J t) => InkWell(
    onTap: () async {
      await Navigator.push(context, MaterialPageRoute<void>(builder: (_) => ChatPage(storeId: widget.storeId, threadId: t.s('id'), buyer: t.s('buyer'))));
      live.currentState?.reload();
    },
    child: Padding(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              if (t.n('unread') > 0) const Padding(padding: EdgeInsets.only(right: 7), child: Icon(Icons.circle, size: 9, color: C.brand)),
              Expanded(child: Text(t.s('buyer'), style: T.name, overflow: TextOverflow.ellipsis)),
              Text(timeAgo(t['lastAt']), style: T.small),
            ],
          ),
          Text(t.s('itemTitle').isEmpty ? t.s('subject') : t.s('itemTitle'), style: T.small, maxLines: 1, overflow: TextOverflow.ellipsis),
          const SizedBox(height: 3),
          Row(
            children: [
              Expanded(
                child: Text('${t.s('lastDirection') == 'out' ? 'You: ' : ''}${t.s('preview').isEmpty ? t.s('subject') : t.s('preview')}', style: T.body, maxLines: 1, overflow: TextOverflow.ellipsis),
              ),
              if (t.b('needsReply')) const Padding(padding: EdgeInsets.only(left: 8), child: Tag('Needs reply', color: C.amber)),
            ],
          ),
        ],
      ),
    ),
  );
}

/// How many messages a chat shows before "Show older messages".
const recentMessages = 5;

/// The whole conversation with the buyer, plus what came in after it was read.
List<J> wholeChat(List<J> own, List<J>? history) {
  if (history == null) return own;
  final fresh = {for (final m in own) m.s('_id'): m}, known = {for (final m in history) m.s('_id')};
  return [
    for (final m in history)
      fresh[m.s('_id')] == null ? m : {...m, 'read': fresh[m.s('_id')]!['read'], if (fresh[m.s('_id')]!.s('body').isNotEmpty) 'body': fresh[m.s('_id')]!['body']},
    ...own.where((m) => !known.contains(m.s('_id'))),
  ];
}

/// replies that were started and not sent, while the app is open
final _drafts = <String, String>{};

class ChatPage extends StatefulWidget {
  const ChatPage({super.key, required this.storeId, required this.threadId, required this.buyer});
  final String storeId, threadId, buyer;
  @override
  State<ChatPage> createState() => _ChatPageState();
}

class _ChatPageState extends State<ChatPage> {
  late final path = '/stores/${widget.storeId}/messages/threads/${widget.threadId}';
  late final text = TextEditingController(text: _drafts[path]);
  final live = GlobalKey<LiveState>();
  J? history;
  bool noHistory = false, all = false, marked = false, drafting = false;

  @override
  void initState() {
    super.initState();
    text.addListener(() {
      _drafts[path] = text.text;
      setState(() {});
    });
    readHistory();
  }

  @override
  void dispose() {
    text.dispose();
    super.dispose();
  }

  Future<void> readHistory() async {
    try {
      final h = await api.get('$path/history');
      if (mounted) setState(() => history = h);
    } catch (_) {
      if (mounted) setState(() => noHistory = history == null);
    }
  }

  Future<void> setRead(bool read) => attempt(() async {
    final r = await api.post('$path/read', {'read': read});
    if (r.s('warning').isNotEmpty) toast(r.s('warning'));
    await live.currentState?.reload();
  });

  Future<void> draft({String facts = '', String hint = ''}) async {
    if (drafting) return;
    if (text.text.trim().isNotEmpty && !await confirm(context, "Replace what you've written?", text: "Claude's draft takes its place.", yes: 'Replace')) return;
    setState(() => drafting = true);
    await attempt(() async {
      final r = await api.post('$path/draft', {if (hint.isNotEmpty) 'instructions': hint, if (facts.isNotEmpty) 'facts': facts});
      text.text = r.s('text');
    }, ok: 'Draft ready. Check it before sending.');
    if (mounted) setState(() => drafting = false);
  }

  Future<void> send(J thread) async {
    final body = text.text.trim();
    final how = thread.s('reply') == 'rtq' ? 'Sent as the answer to their question.' : 'Sent as an eBay message about this order.';
    if (!await confirm(context, 'Send to ${thread.s('buyer')}?', text: '$body\n\n$how', yes: 'Send on eBay')) return;
    await attempt(() async {
      await api.post('$path/reply', {'body': body, 'confirm': true});
      text.clear();
      await live.currentState?.reload();
      readHistory();
    }, ok: 'Sent to ${thread.s('buyer')}');
  }

  Future<void> template(J thread) async {
    try {
      final list = (await api.get('/stores/${widget.storeId}/messages/templates')).l('templates');
      if (!mounted) return;
      if (list.isEmpty) return toast('No saved replies yet. Add them on the website, in this account\'s messages.');
      final body = await pick(context, 'Saved replies', {for (final t in list) t.s('body'): t.s('name')});
      if (body == null) return;
      final item = thread.s('itemTitle').isEmpty ? thread.s('itemId') : thread.s('itemTitle');
      text.text = body.replaceAll(RegExp(r'\{buyer\}', caseSensitive: false), thread.s('buyer')).replaceAll(RegExp(r'\{item\}', caseSensitive: false), item);
    } on ApiError catch (e) {
      toast(e.message, error: true);
    }
  }

  Future<void> assistant() async {
    final facts = await showModalBottomSheet<String>(context: context, isScrollControlled: true, showDragHandle: true, builder: (_) => AssistantSheet(path: path));
    if (facts != null) await draft(facts: facts);
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: Text(widget.buyer),
      actions: [
        IconButton(
          tooltip: 'Mark as unread',
          icon: const Icon(Icons.mark_email_unread_outlined),
          onPressed: () async {
            await setRead(false);
            if (context.mounted) Navigator.pop(context);
          },
        ),
      ],
    ),
    body: SafeArea(
      child: Live(
        path,
        key: live,
        every: 20,
        builder: (context, d, _) {
          final thread = d.m('thread'), listing = d.m('listing');
          if (!marked && thread.n('unread') > 0) {
            marked = true; // opening a conversation marks it read, once
            Future.microtask(() => setRead(true));
          }
          final everything = wholeChat(d.l('messages'), history?.l('messages'));
          final shown = all || everything.length <= recentMessages ? everything : everything.sublist(everything.length - recentMessages);
          final older = everything.length - shown.length;
          return Column(
            children: [
              if (thread.s('itemId').isNotEmpty) item(thread, listing, d.l('cases')),
              Expanded(
                child: ListView(
                  // the newest message is at the bottom, where the reply is written
                  reverse: true,
                  physics: const AlwaysScrollableScrollPhysics(),
                  keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
                  padding: const EdgeInsets.all(14),
                  children: [for (final m in shown.reversed) bubble(m), top(older, everything.length)],
                ),
              ),
              composer(thread),
            ],
          );
        },
      ),
    ),
  );

  Widget top(int older, int total) {
    if (older > 0) return Center(child: Padding(padding: const EdgeInsets.only(bottom: 12), child: OutlinedButton(onPressed: () => setState(() => all = true), child: Text('Show ${count(older, 'older message')}'))));
    final said = history == null && !noHistory
        ? 'Looking for older messages…'
        : noHistory
        ? 'Older messages could not be loaded.'
        : history!.s('note').isEmpty
        ? 'Start of the conversation'
        : history!.s('note');
    return Column(
      children: [
        Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(said, style: T.small, textAlign: TextAlign.center)),
        if (all && total > recentMessages) TextButton(onPressed: () => setState(() => all = false), child: const Text('Show only the last $recentMessages')),
      ],
    );
  }

  Widget item(J thread, J listing, List<J> cases) => Material(
    color: Colors.white,
    child: InkWell(
      onTap: () => openOutside('https://www.ebay.com/itm/${thread.s('itemId')}'),
      child: Container(
        padding: const EdgeInsets.fromLTRB(14, 9, 14, 9),
        decoration: const BoxDecoration(border: Border(bottom: BorderSide(color: C.line))),
        child: Row(
          children: [
            if (listing.s('imageUrl').isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(right: 10),
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(6),
                  child: Image.network(listing.s('imageUrl'), width: 40, height: 40, fit: BoxFit.cover, errorBuilder: (_, _, _) => const SizedBox.shrink()),
                ),
              ),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text([listing.s('title'), thread.s('itemTitle'), 'Item ${thread.s('itemId')}'].firstWhere((x) => x.isNotEmpty), style: T.body.copyWith(fontWeight: FontWeight.w600, color: C.ink), maxLines: 1, overflow: TextOverflow.ellipsis),
                  Text(joined([if (listing['price'] is num) money(listing.n('price')), '#${thread.s('itemId')}']), style: T.small),
                  for (final c in cases.where((c) => c.b('open'))) Text('Open ${c.s('kind').replaceAll('_', ' ')}: ${c.s('status').replaceAll('_', ' ').toLowerCase()}', style: T.small.copyWith(color: C.amber)),
                ],
              ),
            ),
            const Icon(Icons.open_in_new, size: 16, color: C.soft),
          ],
        ),
      ),
    ),
  );

  Widget bubble(J m) {
    final mine = m.s('direction') == 'out';
    final body = m.s('body').isNotEmpty ? m.s('body') : (m.s('subject').isEmpty ? '(no text yet)' : m.s('subject'));
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Column(
        crossAxisAlignment: mine ? CrossAxisAlignment.end : CrossAxisAlignment.start,
        children: [
          if (m.b('other'))
            Padding(
              padding: const EdgeInsets.only(bottom: 3),
              child: Text('About another item: ${m.s('itemTitle').isEmpty ? '#${m.s('itemId')}' : m.s('itemTitle')}', style: T.small, maxLines: 1, overflow: TextOverflow.ellipsis),
            ),
          GestureDetector(
            onLongPress: () => copy(body),
            child: Container(
              constraints: BoxConstraints(maxWidth: MediaQuery.sizeOf(context).width * .82),
              padding: const EdgeInsets.fromLTRB(14, 10, 14, 8),
              decoration: BoxDecoration(
                color: mine ? C.brand : Colors.white,
                border: mine ? null : Border.all(color: C.line),
                borderRadius: BorderRadius.circular(16).copyWith(bottomRight: mine ? const Radius.circular(4) : null, bottomLeft: mine ? null : const Radius.circular(4)),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(body, style: TextStyle(fontSize: 14.5, height: 1.35, color: mine ? Colors.white : C.ink)),
                  const SizedBox(height: 3),
                  Text('${mine ? 'You' : m.s('sender')} · ${dateTime(m['receivedAt'])}', style: TextStyle(fontSize: 11, color: mine ? Colors.white70 : C.soft)),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget composer(J thread) {
    final tooLong = text.text.length > 2000;
    return Container(
      padding: const EdgeInsets.fromLTRB(12, 8, 8, 8),
      decoration: const BoxDecoration(color: Colors.white, border: Border(top: BorderSide(color: C.line))),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(
              children: [
                ActionChip(
                  avatar: drafting ? const SizedBox.square(dimension: 14, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.auto_awesome, size: 16, color: C.brand),
                  label: Text(drafting ? 'Writing…' : 'Draft reply'),
                  onPressed: drafting ? null : draft,
                ),
                const SizedBox(width: 8),
                ActionChip(avatar: const Icon(Icons.support_agent, size: 16, color: C.brand), label: const Text('AI assistant'), onPressed: drafting ? null : assistant),
                const SizedBox(width: 8),
                ActionChip(avatar: const Icon(Icons.notes, size: 16), label: const Text('Saved replies'), onPressed: () => template(thread)),
              ],
            ),
          ),
          const SizedBox(height: 4),
          Row(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Expanded(
                child: TextField(
                  controller: text,
                  minLines: 1,
                  maxLines: 6,
                  textCapitalization: TextCapitalization.sentences,
                  decoration: InputDecoration(hintText: 'Reply to ${thread.s('buyer')}', errorText: tooLong ? '${text.text.length} of 2000 characters' : null),
                ),
              ),
              IconButton(tooltip: 'Send', icon: const Icon(Icons.send), color: C.brand, onPressed: text.text.trim().isEmpty || tooLong ? null : () => send(thread)),
            ],
          ),
        ],
      ),
    );
  }
}

/// Questions about the open conversation. Only the team sees the answers; nothing goes to the buyer.
class AssistantSheet extends StatefulWidget {
  const AssistantSheet({super.key, required this.path});
  final String path;
  @override
  State<AssistantSheet> createState() => _AssistantSheetState();
}

final _turns = <String, List<J>>{};

class _AssistantSheetState extends State<AssistantSheet> {
  static const quick = {
    'Summarize': 'Summarize this conversation: what does the buyer want, and what is still open?',
    'Does it fit?': "Does this part fit the buyer's vehicle?",
    'Do we have this part?': 'Do we have the part this buyer needs, in any of our stores or at a vendor?',
  };
  late final turns = _turns.putIfAbsent(widget.path, () => []);
  final text = TextEditingController();
  String asking = '', error = '';

  @override
  void dispose() {
    text.dispose();
    super.dispose();
  }

  Future<void> ask(String question) async {
    if (asking.isNotEmpty || question.length < 2) return;
    FocusScope.of(context).unfocus();
    setState(() {
      asking = question;
      error = '';
    });
    try {
      final r = await api.post('${widget.path}/assist', {'question': question, 'history': turns.length > 12 ? turns.sublist(turns.length - 12) : turns});
      turns.addAll([
        {'from': 'team', 'text': question},
        {'from': 'assistant', 'text': r.s('text')},
      ]);
      text.clear();
    } on ApiError catch (e) {
      error = e.message;
    }
    if (mounted) setState(() => asking = '');
  }

  @override
  Widget build(BuildContext context) => Padding(
    padding: EdgeInsets.fromLTRB(16, 0, 16, 12 + MediaQuery.viewInsetsOf(context).bottom),
    child: SafeArea(
      child: ConstrainedBox(
        constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * .72),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text('AI assistant', style: T.h2),
            const Text('Only your team sees this. It checks all connected stores and vendors.', style: T.small),
            const SizedBox(height: 8),
            Wrap(spacing: 8, children: [for (final x in quick.entries) ActionChip(label: Text(x.key), onPressed: asking.isEmpty ? () => ask(x.value) : null)]),
            Flexible(
              child: ListView(
                shrinkWrap: true,
                reverse: true,
                children: [
                  if (error.isNotEmpty) Note(error, color: C.red),
                  if (asking.isNotEmpty) ListTile(contentPadding: EdgeInsets.zero, leading: const SizedBox.square(dimension: 20, child: CircularProgressIndicator(strokeWidth: 2)), title: Text(asking, style: T.name), subtitle: const Text('Reading the chat and checking our stock…')),
                  for (final t in turns.reversed)
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 6),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          SelectableText(t.s('text'), style: t.s('from') == 'team' ? T.name : T.body),
                          if (t.s('from') == 'assistant') TextButton(style: TextButton.styleFrom(padding: EdgeInsets.zero), onPressed: () => Navigator.pop(context, t.s('text')), child: const Text('Draft a reply from this')),
                        ],
                      ),
                    ),
                ],
              ),
            ),
            const SizedBox(height: 8),
            Row(
              children: [
                Expanded(child: TextField(controller: text, onSubmitted: (v) => ask(v.trim()), decoration: const InputDecoration(hintText: 'Ask about this chat, a part or a car'))),
                IconButton(tooltip: 'Ask', icon: const Icon(Icons.arrow_upward), color: C.brand, onPressed: asking.isEmpty ? () => ask(text.text.trim()) : null),
              ],
            ),
          ],
        ),
      ),
    ),
  );
}
