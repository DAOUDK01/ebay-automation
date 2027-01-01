import 'package:material_ui/material_ui.dart';

import '../api.dart';
import '../call.dart';
import '../ui.dart';
import '../util.dart';
import 'crm.dart';
import 'customer.dart';
import 'dashboard.dart';

class CallsPage extends StatelessWidget {
  const CallsPage({super.key});
  @override
  Widget build(BuildContext context) => const DefaultTabController(
    length: 3,
    child: Column(
      children: [
        Material(color: Colors.white, child: TabBar(tabs: [Tab(text: 'To call'), Tab(text: 'Dial'), Tab(text: 'History')])),
        Expanded(child: TabBarView(children: [ToCall(), Dialer(), CallHistory()])),
      ],
    ),
  );
}

/// Marketing calls in the UAE are only allowed from 9 am to 6 pm.
Widget uaeHours() {
  final hour = DateTime.now().toUtc().add(const Duration(hours: 4)).hour;
  return hour >= 9 && hour < 18 ? const SizedBox.shrink() : const Note("It's outside 9 am to 6 pm in the UAE. Marketing calls there are only allowed between those hours.");
}

class ToCall extends StatefulWidget {
  const ToCall({super.key});
  @override
  State<ToCall> createState() => _ToCallState();
}

class _ToCallState extends State<ToCall> {
  bool mine = !(api.me?.admin ?? true);
  @override
  Widget build(BuildContext context) => Live(
    '/customers/followups${by(mine ? api.me!.name : '')}',
    builder: (context, d, live) {
      final seen = <String>{};
      final rows = <Widget>[];
      void add(String key, String Function(J) why, Color color) {
        for (final c in d.m(key).l('rows')) {
          if (c.s('phone').isNotEmpty && seen.add(c.s('id'))) rows.add(CardRow(c, live: live, side: why(c), sideColor: color));
        }
      }

      add('overdue', (c) => 'Missed: ${dayText(c.s('followUpOn'))}', C.red);
      add('due', (_) => 'Today', C.blue);
      add('waiting', (c) => 'Waiting since ${timeAgo(c['lastInboundAt'])}', C.amber);
      return PageList([
        uaeHours(),
        Wrap(
          spacing: 8,
          children: [
            ChoiceChip(label: const Text('My customers'), selected: mine, onSelected: (_) => setState(() => mine = true)),
            ChoiceChip(label: const Text("Everybody's"), selected: !mine, onSelected: (_) => setState(() => mine = false)),
          ],
        ),
        const SizedBox(height: 10),
        Panel(title: 'To call (${rows.length})', subtitle: 'Follow-ups due and customers waiting for an answer', flush: true, child: Rows(rows, empty: mine ? 'Nobody is waiting for you.' : 'Nobody is waiting for a call.')),
        if (api.me?.admin ?? false)
          Live(
            '/calls/day',
            inline: true,
            quiet: true,
            builder: (context, x, _) => Panel(
              title: 'Calls today',
              child: x.l('agents').isEmpty
                  ? const Text('No calls yet today.', style: T.small)
                  : Column(children: [for (final a in x.l('agents')) Line(a.s('agent').isEmpty ? 'No name' : a.s('agent'), '${a.n('made')} made, ${a.n('answered')} answered')]),
            ),
          ),
      ]);
    },
  );
}

class Dialer extends StatefulWidget {
  const Dialer({super.key});
  @override
  State<Dialer> createState() => _DialerState();
}

class _DialerState extends State<Dialer> {
  String text = '';
  bool get number => RegExp(r'^[+\d][\d\s().-]*$').hasMatch(text) && text.replaceAll(RegExp(r'\D'), '').length >= 3;
  @override
  Widget build(BuildContext context) => Live(
    '/calls/contacts?${q({'q': text})}',
    every: 0,
    builder: (context, d, _) {
      final found = d.l('contacts');
      return PageList([
        uaeHours(),
        SearchField(hint: 'Name or phone number', initial: text, onSearch: (v) => setState(() => text = v)),
        const SizedBox(height: 10),
        if (number) ...[
          FilledButton.icon(style: FilledButton.styleFrom(backgroundColor: C.green), onPressed: () => startCall(context, text), icon: const Icon(Icons.phone, size: 18), label: Text('Call $text')),
          const SizedBox(height: 14),
        ],
        if (found.isNotEmpty)
          Panel(
            title: text.isEmpty ? 'Vendors' : 'Found',
            flush: true,
            child: Rows([
              for (final c in found)
                ListTile(
                  title: Text(c.s('name'), style: T.name),
                  subtitle: Text(joined([c.s('phone'), c.s('detail')]), style: T.small, maxLines: 1, overflow: TextOverflow.ellipsis),
                  trailing: c.b('doNotCall') ? const Tag('Do not call', color: C.red) : CallButton(c.s('phone'), name: c.s('name')),
                  onTap: c.s('type') == 'customer' ? () => go(context, CustomerPage(c.s('id'))) : null,
                ),
            ]),
          )
        else if (!number)
          Blank(text.isEmpty ? 'Type a name or a number' : 'Nobody found', text: text.isEmpty ? '' : 'Nobody with this name has a phone number saved.'),
      ]);
    },
  );
}

class CallHistory extends StatefulWidget {
  const CallHistory({super.key});
  @override
  State<CallHistory> createState() => _CallHistoryState();
}

class _CallHistoryState extends State<CallHistory> {
  String show = '';
  int page = 1;
  @override
  Widget build(BuildContext context) => Live(
    '/calls?${q({'agent': '', 'show': show, 'page': '$page'})}',
    builder: (context, d, _) => PageList([
      Choice(
        label: 'Which calls',
        value: show,
        options: const {'': 'All calls', 'out': 'Calls we made', 'in': 'Calls we got', 'missed': 'Missed'},
        onPick: (v) => setState(() {
          show = v;
          page = 1;
        }),
      ),
      const SizedBox(height: 12),
      Panel(
        flush: true,
        child: Rows([
          for (final c in d.l('calls'))
            ListTile(
              leading: Icon(c.s('direction') == 'in' ? Icons.call_received : Icons.call_made, size: 20, color: (callStatus[c.s('status')] ?? callStatus['active']!).$2),
              title: Text(c.s('contactName').isEmpty ? c.s('number') : c.s('contactName'), style: T.name),
              subtitle: Text(
                [
                  joined([(callStatus[c.s('status')] ?? callStatus['active']!).$1, outcomes[c.s('outcome')] ?? '', if (c.n('seconds') > 0) '${c.n('seconds') ~/ 60}:${'${c.n('seconds') % 60}'.padLeft(2, '0')}']),
                  if (c.s('note').isNotEmpty) c.s('note'),
                  joined([c.s('agent'), dateTime(c['at'])]),
                ].join('\n'),
                style: T.small,
              ),
              trailing: CallButton(c.s('number'), name: c.s('contactName')),
              onTap: c.s('contactType') == 'customer' ? () => go(context, CustomerPage(c.s('contactId'))) : null,
            ),
        ], empty: 'No calls here yet.'),
      ),
      Pager(page: d.n('page'), pageSize: d.n('pageSize'), total: d.n('total'), onPage: (p) => setState(() => page = p)),
    ]),
  );
}
