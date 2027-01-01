import 'package:material_ui/material_ui.dart';

import '../api.dart';
import '../call.dart';
import '../ui.dart';
import '../util.dart';
import 'customer.dart';
import 'leads.dart';

const stages = {
  'new': ('New', C.soft),
  'contacted': ('Contacted', C.blue),
  'interested': ('Interested', C.brand),
  'sourcing': ('Finding the part', C.blue),
  'quoted': ('Quoted', C.amber),
  'closing': ('Close to win', C.green),
  'customer': ('Won', C.green),
  'lost': ('Lost', C.red),
};
(String, Color) stageOf(String key) => stages[key] ?? stages['new']!;
final stageNames = {for (final s in stages.entries) s.key: s.value.$1};
const lostReasons = ['Price too high', "We don't have the part", 'Bought elsewhere', 'No answer', 'Too far / delivery', 'Not a real request'];

/// The change to send for a new stage; asks why when the deal is lost. null = changed their mind.
Future<J?> askStage(BuildContext context, String now) async {
  final stage = await pick(context, 'Move to', stageNames, chosen: now);
  if (stage == null || stage == now || !context.mounted) return null;
  if (stage != 'lost') return {'stage': stage};
  final why = await pick(context, 'Why is it lost?', {for (final r in lostReasons) r: r});
  return why == null ? null : {'stage': stage, 'lostReason': why};
}

class CrmPage extends StatefulWidget {
  const CrmPage({super.key});
  @override
  State<CrmPage> createState() => _CrmPageState();
}

class _CrmPageState extends State<CrmPage> {
  /// members start with their own customers, as on the website
  String agent = '';
  int refreshed = 0;

  @override
  void initState() {
    super.initState();
    if (!(api.me?.admin ?? true)) agent = api.me!.name;
    api.get('/leads/settings').then((_) => mounted ? setState(() {}) : null).ignore();
  }

  Future<void> add() async {
    final id = await showModalBottomSheet<String>(context: context, isScrollControlled: true, showDragHandle: true, builder: (_) => const AddCustomer());
    if (id != null && mounted) go(context, CustomerPage(id));
  }

  @override
  Widget build(BuildContext context) => DefaultTabController(
    length: 3,
    child: Column(
      children: [
        Material(
          color: Colors.white,
          child: Column(
            children: [
              const TabBar(tabs: [Tab(text: 'Follow-ups'), Tab(text: 'Pipeline'), Tab(text: 'All')]),
              Padding(
                padding: const EdgeInsets.fromLTRB(14, 16, 6, 10),
                child: Row(
                  children: [
                    Expanded(
                      child: Choice(label: 'Customers of', value: agent, options: agentOptions('Everybody', agent), onPick: (v) => setState(() => agent = v)),
                    ),
                    const SizedBox(width: 4),
                    TextButton.icon(onPressed: add, icon: const Icon(Icons.add, size: 18), label: const Text('New')),
                  ],
                ),
              ),
            ],
          ),
        ),
        Expanded(child: TabBarView(children: [FollowUps(agent: agent), Pipeline(agent: agent), AllCustomers(agent: agent)])),
      ],
    ),
  );
}

String by(String agent) => agent.isEmpty ? '' : '?${q({'assignee': agent})}';

class CardRow extends StatelessWidget {
  const CardRow(this.c, {super.key, required this.live, this.side = '', this.sideColor = C.soft, this.menu});
  final J c;
  final LiveState live;
  final String side;
  final Color sideColor;
  final Widget? menu;
  @override
  Widget build(BuildContext context) => InkWell(
    onTap: () async {
      await Navigator.push(context, MaterialPageRoute<void>(builder: (_) => CustomerPage(c.s('id'))));
      if (live.mounted) live.reload();
    },
    child: Padding(
      padding: const EdgeInsets.fromLTRB(16, 10, 4, 10),
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(c.s('name'), style: T.name, maxLines: 1, overflow: TextOverflow.ellipsis),
                if (joined([c.s('lookingFor'), c.s('vehicle')]).isNotEmpty) Text(joined([c.s('lookingFor'), c.s('vehicle')]), style: T.body, maxLines: 1, overflow: TextOverflow.ellipsis),
                if (c.s('followUpOn').isNotEmpty && c.s('followUpNote').isNotEmpty)
                  Text(c.s('followUpNote'), style: T.small, maxLines: 2, overflow: TextOverflow.ellipsis)
                else if (c.b('waiting') && c.s('lastMessage').isNotEmpty)
                  Text('“${c.s('lastMessage')}”', style: T.small, maxLines: 2, overflow: TextOverflow.ellipsis),
                const SizedBox(height: 3),
                Text.rich(
                  TextSpan(
                    children: [
                      if (side.isNotEmpty) TextSpan(text: side, style: TextStyle(color: sideColor, fontWeight: FontWeight.w600)),
                      TextSpan(text: (side.isEmpty ? '' : ' · ') + joined([if (c['value'] is Map) money(c.m('value').n('amount'), c.m('value').s('currency')), c.s('assignee').isEmpty ? 'Not assigned' : c.s('assignee')])),
                    ],
                  ),
                  style: T.small,
                ),
              ],
            ),
          ),
          CallButton(c.s('phone'), name: c.s('name')),
          ?menu,
        ],
      ),
    ),
  );
}

class FollowUps extends StatelessWidget {
  const FollowUps({super.key, required this.agent});
  final String agent;

  Future<void> plan(BuildContext context, J c, LiveState live) async {
    final today = nowPk();
    String later(int days) => isoDay(DateTime(today.year, today.month, today.day + days));
    final to = await pick(context, 'Follow up with ${c.s('name')}', {'': 'Done, no follow-up', later(1): 'Tomorrow', later(3): 'In 3 days', later(7): 'In a week', later(30): 'In a month'});
    if (to == null) return;
    await attempt(() async {
      await api.patch('/customers/${c.s('id')}', {'followUpOn': to, if (to.isEmpty) 'followUpNote': ''});
      await live.reload();
    }, ok: to.isEmpty ? '${c.s('name')}: done' : '${c.s('name')}: ${dayText(to)}');
  }

  @override
  Widget build(BuildContext context) => Live(
    '/customers/followups${by(agent)}',
    builder: (context, d, live) {
      Widget part(String key, String title, String about, (String, Color) Function(J) side) {
        final list = d.m(key), rows = list.l('rows');
        if (rows.isEmpty) return const SizedBox.shrink();
        return Panel(
          title: '$title (${list.n('count')})',
          subtitle: rows.length < list.n('count') ? '$about The first ${rows.length} are shown.' : about,
          flush: true,
          child: Rows([
            for (final c in rows)
              CardRow(
                c,
                live: live,
                side: side(c).$1,
                sideColor: side(c).$2,
                menu: IconButton(tooltip: 'Change the follow-up', icon: const Icon(Icons.event_available_outlined, color: C.soft), onPressed: () => plan(context, c, live)),
              ),
          ]),
        );
      }

      final none = ['waiting', 'overdue', 'due', 'upcoming'].every((k) => d.m(k).n('count') == 0);
      return PageList([
        if (none) const Blank('Nothing to follow up', text: 'Customers who wrote, and the follow-ups you plan, show up here.'),
        part('overdue', 'Missed', 'Their date has passed.', (c) => (dayText(c.s('followUpOn')), C.red)),
        part('due', 'Today', 'Planned for today.', (c) => ('Today', C.blue)),
        part('waiting', 'Waiting for an answer', 'They wrote after our last contact.', (c) => ('Wrote ${timeAgo(c['lastInboundAt'])}', C.amber)),
        part('upcoming', 'Coming up', 'Planned for later.', (c) => (dayText(c.s('followUpOn')), C.soft)),
        if (d.n('noPlan') > 0) Text('${count(d.n('noPlan'), 'open customer')} without a next step.', style: T.small, textAlign: TextAlign.center),
      ]);
    },
  );
}

class Pipeline extends StatefulWidget {
  const Pipeline({super.key, required this.agent});
  final String agent;
  @override
  State<Pipeline> createState() => _PipelineState();
}

class _PipelineState extends State<Pipeline> {
  String stage = '';
  @override
  Widget build(BuildContext context) => Live(
    '/customers/pipeline${by(widget.agent)}',
    builder: (context, d, live) {
      final columns = d.l('columns');
      if (columns.isEmpty) return const PageList([Blank('No customers yet')]);
      final chosen = columns.firstWhere((c) => c.s('stage') == stage, orElse: () => columns.firstWhere((c) => c.n('count') > 0, orElse: () => columns.first));
      final cards = chosen.l('cards');
      return PageList([
        Wrap(
          spacing: 8,
          children: [
            for (final c in columns)
              ChoiceChip(
                showCheckmark: false,
                avatar: Icon(Icons.circle, size: 10, color: stageOf(c.s('stage')).$2),
                label: Text('${stageOf(c.s('stage')).$1} ${c.n('count')}'),
                selected: c.s('stage') == chosen.s('stage'),
                onSelected: (_) => setState(() => stage = c.s('stage')),
              ),
          ],
        ),
        const SizedBox(height: 10),
        Panel(
          title: stageOf(chosen.s('stage')).$1,
          subtitle: joined([
            if (chosen.m('value').isNotEmpty) chosen.m('value').entries.map((e) => money(e.value as num, e.key)).join(' + '),
            if (cards.length < chosen.n('count')) 'The first ${cards.length} of ${chosen.n('count')} are shown',
          ]),
          flush: true,
          child: Rows([
            for (final c in cards)
              CardRow(
                c,
                live: live,
                side: c.b('waiting') ? 'Waiting' : '',
                sideColor: C.amber,
                menu: IconButton(
                  tooltip: 'Move to another stage',
                  icon: const Icon(Icons.swap_horiz, color: C.soft),
                  onPressed: () async {
                    final change = await askStage(context, c.s('stage'));
                    if (change == null) return;
                    await attempt(() async {
                      await api.patch('/customers/${c.s('id')}', change);
                      await live.reload();
                    }, ok: '${c.s('name')}: ${stageNames[change['stage']]}');
                  },
                ),
              ),
          ], empty: 'Nobody is in this stage.'),
        ),
      ]);
    },
  );
}

class AllCustomers extends StatefulWidget {
  const AllCustomers({super.key, required this.agent});
  final String agent;
  @override
  State<AllCustomers> createState() => _AllCustomersState();
}

class _AllCustomersState extends State<AllCustomers> {
  String search = '', stage = '';
  int page = 1;

  @override
  void didUpdateWidget(AllCustomers old) {
    super.didUpdateWidget(old);
    if (old.agent != widget.agent) page = 1;
  }

  void set(VoidCallback change) => setState(() {
    change();
    page = 1;
  });

  @override
  Widget build(BuildContext context) => Live(
    '/customers?${q({'q': search, 'stage': stage, 'assignee': widget.agent, 'page': '$page'})}',
    builder: (context, d, live) {
      final rows = d.l('customers'), counts = d.m('stages');
      return PageList([
        SearchField(hint: 'Name, number, car, part', initial: search, onSearch: (v) => set(() => search = v)),
        const SizedBox(height: 10),
        Choice(
          label: 'Stage',
          value: stage,
          options: {'': 'All stages', for (final s in stageNames.entries) s.key: '${s.value} (${counts.n(s.key)})'},
          onPick: (v) => set(() => stage = v),
        ),
        Padding(padding: const EdgeInsets.symmetric(vertical: 10, horizontal: 2), child: Text(count(d.n('total'), 'customer'), style: T.small)),
        if (rows.isEmpty)
          const Blank('Nobody found', text: 'Try other words or another stage.')
        else
          Panel(
            flush: true,
            child: Rows([
              for (final c in rows)
                ListTile(
                  onTap: () async {
                    await Navigator.push(context, MaterialPageRoute<void>(builder: (_) => CustomerPage(c.s('id'))));
                    live.reload();
                  },
                  title: Row(
                    children: [
                      Flexible(child: Text(customerName(c), style: T.name, overflow: TextOverflow.ellipsis)),
                      const SizedBox(width: 8),
                      Tag(stageOf(c.s('stage')).$1, color: stageOf(c.s('stage')).$2),
                    ],
                  ),
                  subtitle: Text(
                    [
                      joined([c.s('lookingFor'), for (final v in c.l('vehicles').take(1)) carOf(v)]),
                      joined([c.s('phone'), c.s('assignee')]),
                    ].where((x) => x.isNotEmpty).join('\n'),
                    style: T.small,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                  ),
                  trailing: c.b('doNotCall') ? null : CallButton(c.s('phone'), name: customerName(c)),
                ),
            ]),
          ),
        Pager(page: d.n('page'), pageSize: d.n('pageSize'), total: d.n('total'), onPage: (p) => setState(() => page = p)),
      ]);
    },
  );
}

class AddCustomer extends StatefulWidget {
  const AddCustomer({super.key});
  @override
  State<AddCustomer> createState() => _AddCustomerState();
}

class _AddCustomerState extends State<AddCustomer> {
  final f = {for (final k in ['name', 'phone', 'city', 'lookingFor', 'make', 'model', 'year', 'notes']) k: TextEditingController()};
  String source = 'phone';
  late String assignee = (api.me?.admin ?? true) ? '' : api.me!.name;

  @override
  void dispose() {
    for (final t in f.values) {
      t.dispose();
    }
    super.dispose();
  }

  String v(String k) => f[k]!.text.trim();

  Widget field(String k, String label, {TextInputType? type, int lines = 1}) => Padding(
    padding: const EdgeInsets.only(bottom: 10),
    child: TextField(controller: f[k], keyboardType: type, minLines: lines, maxLines: lines == 1 ? 1 : 5, textCapitalization: type == null ? TextCapitalization.sentences : TextCapitalization.none, decoration: InputDecoration(labelText: label)),
  );

  @override
  Widget build(BuildContext context) => SingleChildScrollView(
    padding: EdgeInsets.fromLTRB(20, 0, 20, 20 + MediaQuery.viewInsetsOf(context).bottom + MediaQuery.paddingOf(context).bottom),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const Text('New customer', style: T.h2),
        const SizedBox(height: 14),
        field('name', 'Name'),
        field('phone', 'Phone', type: TextInputType.phone),
        field('lookingFor', 'Looking for'),
        Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Expanded(child: field('make', 'Car make')),
            const SizedBox(width: 8),
            Expanded(child: field('model', 'Model')),
            const SizedBox(width: 8),
            SizedBox(width: 80, child: field('year', 'Year', type: TextInputType.number)),
          ],
        ),
        field('city', 'City'),
        Choice(label: 'How they found us', value: source, options: sources, onPick: (x) => setState(() => source = x)),
        const SizedBox(height: 10),
        Choice(label: 'Agent', value: assignee, options: agentOptions('Nobody', assignee), onPick: (x) => setState(() => assignee = x)),
        const SizedBox(height: 10),
        field('notes', 'Notes', lines: 2),
        Act('Save customer', () async {
          if (v('name').isEmpty && v('phone').isEmpty) return toast('Enter a name or a phone number', error: true);
          String? id;
          final car = {for (final k in ['make', 'model', 'year']) if (v(k).isNotEmpty) k: v(k)};
          final ok = await attempt(() async {
            final r = await api.post('/customers', {
              for (final k in ['name', 'phone', 'city', 'lookingFor', 'notes']) k: v(k),
              'source': source,
              'assignee': assignee,
              if (car.isNotEmpty) 'vehicles': [car],
            });
            id = r.m('customer').s('id');
          }, ok: 'Customer saved');
          if (ok && context.mounted) Navigator.pop(context, id);
        }, main: true),
      ],
    ),
  );
}
