import 'package:material_ui/material_ui.dart';

import '../api.dart';
import '../call.dart';
import '../ui.dart';
import '../util.dart';
import '../web.dart';
import 'customer.dart';
import 'team.dart';

const leadStatus = {'new': 'New', 'sourcing': 'Sourcing', 'quoted': 'Quoted', 'won': 'Won', 'lost': 'Lost'};
const availability = {
  'in_stock': ('In stock', C.green),
  'vendor': ('Vendor has it', C.amber),
  'possible': ('Possible match', C.blue),
  'not_found': ('Not in stock', C.red),
  'unknown': ('Needs details', C.soft),
};
(String, Color) availOf(String key) => availability[key] ?? availability['unknown']!;
String carOf(J car) => joined([car.s('year'), car.s('make'), car.s('model')], ' ');
String leadName(J l) => l.s('name').isNotEmpty ? l.s('name') : (l.s('waId').isEmpty ? 'Customer' : '+${l.s('waId')}');

/// The agents customers can be given to.
Map<String, String> agentOptions(String none, [String also = '']) {
  final team = api.cache['/leads/settings']?.m('settings').ss('team') ?? const <String>[];
  return {
    '': none,
    for (final n in {...team, if (also.isNotEmpty && also != '-') also}) n: n,
  };
}

class LeadsPage extends StatefulWidget {
  const LeadsPage({super.key});
  @override
  State<LeadsPage> createState() => _LeadsPageState();
}

class _LeadsPageState extends State<LeadsPage> {
  String status = 'open', avail = '', assignee = '', search = '';
  int page = 1;
  final live = GlobalKey<LiveState>();

  @override
  void initState() {
    super.initState();
    api.get('/leads/settings').then((_) => mounted ? setState(() {}) : null).ignore();
  }

  void set(VoidCallback change) => setState(() {
    change();
    page = 1;
  });

  Future<void> open(String id) async {
    await Navigator.push(context, MaterialPageRoute<void>(builder: (_) => LeadPage(id)));
    live.currentState?.reload();
  }

  Future<void> add() async {
    final id = await showModalBottomSheet<String>(context: context, isScrollControlled: true, showDragHandle: true, builder: (_) => const AddLead());
    if (id != null) await open(id);
  }

  @override
  Widget build(BuildContext context) => Live(
    '/leads?${q({'status': status, 'availability': avail, 'assignee': assignee, 'q': search, 'page': '$page'})}',
    key: live,
    every: 20,
    builder: (context, d, _) {
      final leads = d.l('leads');
      return PageList([
        SearchField(hint: 'Customer, car, part, VIN', onSearch: (v) => set(() => search = v)),
        const SizedBox(height: 10),
        Row(
          children: [
            Expanded(
              child: Choice(label: 'Status', value: status, options: {'open': 'Open', '': 'All', ...leadStatus}, onPick: (v) => set(() => status = v)),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Choice(label: 'Agent', value: assignee, options: {...agentOptions('Anyone', assignee), '-': 'Unassigned'}, onPick: (v) => set(() => assignee = v)),
            ),
          ],
        ),
        SingleChildScrollView(
          scrollDirection: Axis.horizontal,
          padding: const EdgeInsets.symmetric(vertical: 8),
          child: Row(
            children: [
              for (final a in availability.entries)
                Padding(
                  padding: const EdgeInsets.only(right: 8),
                  child: FilterChip(
                    avatar: Icon(Icons.circle, size: 10, color: a.value.$2),
                    label: Text('${a.value.$1} ${d.m('open').n(a.key)}'),
                    selected: avail == a.key,
                    showCheckmark: false,
                    onSelected: (_) => set(() {
                      avail = avail == a.key ? '' : a.key;
                      status = 'open';
                    }),
                  ),
                ),
            ],
          ),
        ),
        Row(
          children: [
            Expanded(child: Text(count(d.n('total'), 'lead'), style: T.small)),
            TextButton.icon(onPressed: add, icon: const Icon(Icons.add, size: 18), label: const Text('Add by hand')),
          ],
        ),
        if (leads.isEmpty) const Blank('No leads here', text: 'WhatsApp part requests show up here. Try other filters.') else Panel(flush: true, child: Rows([for (final l in leads) row(l)])),
        Pager(page: d.n('page'), pageSize: d.n('pageSize'), total: d.n('total'), onPage: (p) => setState(() => page = p)),
      ]);
    },
  );

  Widget row(J l) {
    final (label, color) = availOf(l.s('availability'));
    final part = [l.s('partDescription'), l.ss('partNumbers').join(', '), l.s('lastMessage'), '—'].firstWhere((x) => x.isNotEmpty);
    return InkWell(
      onTap: () => open(l.s('id')),
      child: Container(
        padding: const EdgeInsets.fromLTRB(13, 12, 16, 12),
        decoration: BoxDecoration(border: Border(left: BorderSide(color: color, width: 3))),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Flexible(child: Text(leadName(l), style: T.name, overflow: TextOverflow.ellipsis)),
                if (l.n('unread') > 0) Padding(padding: const EdgeInsets.only(left: 6), child: Badge(label: Text('${l.n('unread')}'), backgroundColor: C.brand)),
                const Spacer(),
                Text(timeAgo(l['lastMessageAt']), style: T.small),
              ],
            ),
            Text(joined([part, carOf(l.m('car'))]), style: T.body, maxLines: 1, overflow: TextOverflow.ellipsis),
            const SizedBox(height: 5),
            Row(
              children: [
                Tag(l.b('analyzing') ? 'Checking…' : label, color: l.b('analyzing') ? C.soft : color),
                const Spacer(),
                Text(joined([leadStatus[l.s('status')] ?? '', l.s('assignee')]), style: T.small),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class AddLead extends StatefulWidget {
  const AddLead({super.key});
  @override
  State<AddLead> createState() => _AddLeadState();
}

class _AddLeadState extends State<AddLead> {
  final name = TextEditingController(), phone = TextEditingController(), text = TextEditingController();
  @override
  void dispose() {
    name.dispose();
    phone.dispose();
    text.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => SingleChildScrollView(
    padding: EdgeInsets.fromLTRB(20, 0, 20, 20 + MediaQuery.viewInsetsOf(context).bottom + MediaQuery.paddingOf(context).bottom),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const Text('Add a lead', style: T.h2),
        const SizedBox(height: 14),
        TextField(controller: name, textCapitalization: TextCapitalization.words, decoration: const InputDecoration(labelText: 'Customer name')),
        const SizedBox(height: 10),
        TextField(controller: phone, keyboardType: TextInputType.phone, decoration: const InputDecoration(labelText: 'Phone (optional)')),
        const SizedBox(height: 10),
        TextField(controller: text, minLines: 3, maxLines: 6, decoration: const InputDecoration(labelText: 'What they asked for', hintText: 'e.g. front right headlight for a 2015 Nissan Sunny')),
        const SizedBox(height: 14),
        Act('Add and check', () async {
          if (text.text.trim().isEmpty) return toast('Write what they asked for', error: true);
          String? id;
          final ok = await attempt(() async => id = (await api.post('/leads', {'name': name.text, 'phone': phone.text, 'text': text.text})).m('lead').s('id'), ok: 'Lead added and checked');
          if (ok && context.mounted) Navigator.pop(context, id);
        }, main: true),
      ],
    ),
  );
}

class LeadPage extends StatefulWidget {
  const LeadPage(this.id, {super.key});
  final String id;
  @override
  State<LeadPage> createState() => _LeadPageState();
}

class _LeadPageState extends State<LeadPage> {
  final live = GlobalKey<LiveState>();
  late final path = '/leads/${widget.id}';

  void show(J lead) => live.currentState?.put({...?live.currentState?.data, 'lead': lead});
  Future<bool> patch(J body, [String? ok]) => attempt(() async => show((await api.patch(path, body)).m('lead')), ok: ok);

  Future<void> editRequest(J l) async {
    final car = l.m('car');
    final r = await editFields(context, 'What the customer wants', {
      'make': ('Make', car.s('make')),
      'model': ('Model', car.s('model')),
      'year': ('Year', car.s('year')),
      'vin': ('VIN', car.s('vin')),
      'partDescription': ('Parts', l.s('partDescription')),
      'partNumbers': ('Part numbers', l.ss('partNumbers').join(', ')),
    });
    if (r == null || r.isEmpty) return;
    await patch({for (final e in r.entries) e.key: e.key == 'partNumbers' ? [for (final x in e.value.split(RegExp(r'[,\n]+'))) if (x.trim().isNotEmpty) x.trim()] : e.value}, 'Saved and checked again');
  }

  Future<void> quote() => attempt(() async {
    final r = await api.post('/quotes', {'leadId': widget.id});
    if (mounted) openWeb(context, '/quotes/${r.m('quote').s('id')}', 'Quotation');
  });

  Future<void> saveCustomer() => attempt(() async {
    final r = await api.post('/customers/from-lead', {'leadId': widget.id});
    toast(r.b('created') ? 'Saved to Customers' : 'Already in Customers: updated');
    if (mounted) go(context, CustomerPage(r.m('customer').s('id')));
  });

  Future<void> remove() async {
    if (!await confirm(context, 'Delete this lead?', text: "This can't be undone. The chat in WATI isn't affected.", yes: 'Delete lead', danger: true)) return;
    if (await attempt(() => api.delete(path), ok: 'Lead deleted') && mounted) Navigator.pop(context);
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Lead'), actions: [if (api.me?.admin ?? false) IconButton(tooltip: 'Delete lead', icon: const Icon(Icons.delete_outline), onPressed: remove)]),
    body: SafeArea(
      child: Live(
        path,
        key: live,
        every: 20,
        builder: (context, d, _) {
          final l = d.m('lead'), ai = l.m('ai'), matches = ai.l('matches'), messages = d.l('messages');
          final (label, color) = availOf(l.s('availability'));
          return PageList([
            Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [Text(leadName(l), style: T.h1), if (l.s('waId').isNotEmpty) Text('+${l.s('waId')}', style: T.small)],
                  ),
                ),
                if (l.s('waId').isNotEmpty) CallButton('+${l.s('waId')}', name: leadName(l)),
              ],
            ),
            const SizedBox(height: 10),
            if (l.s('watiLink').isNotEmpty) ...[
              FilledButton.icon(style: FilledButton.styleFrom(backgroundColor: C.green), onPressed: () => openChat(l.s('watiLink'), leadName(l)), icon: const Icon(Icons.chat_outlined, size: 18), label: const Text('Open chat in WATI')),
              const SizedBox(height: 10),
            ],
            Row(
              children: [
                Expanded(child: Act('Quotation', quote, icon: Icons.description_outlined)),
                const SizedBox(width: 10),
                Expanded(child: Act('Save customer', saveCustomer, icon: Icons.person_add_alt)),
              ],
            ),
            const SizedBox(height: 14),
            Row(
              children: [
                Expanded(child: Choice(label: 'Status', value: l.s('status'), options: leadStatus, onPick: (v) => patch({'status': v}))),
                const SizedBox(width: 10),
                Expanded(
                  child: Choice(label: 'Assigned to', value: l.s('assignee'), options: agentOptions('Nobody', l.s('assignee')), onPick: (v) => patch({'assignee': v}, v.isEmpty ? 'Unassigned' : 'Assigned to $v')),
                ),
              ],
            ),
            const SizedBox(height: 14),
            Panel(
              title: 'AI stock check',
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Tag(l.b('analyzing') ? 'Checking…' : label, color: l.b('analyzing') ? C.soft : color),
                  const SizedBox(height: 8),
                  Text(
                    l.b('analyzing')
                        ? 'Waiting for the customer to finish typing, then the AI reads the messages and checks our stock.'
                        : ai.s('summary').isNotEmpty
                        ? ai.s('summary')
                        : l.s('availability') == 'unknown'
                        ? 'Not enough to check yet: no part or car named. Ask the customer in WATI, or fill in the request below.'
                        : 'No summary.',
                    style: T.body,
                  ),
                  for (final e in [ai.s('error'), l.s('extractError')])
                    if (e.isNotEmpty) Text(e, style: T.small.copyWith(color: C.amber)),
                  const SizedBox(height: 10),
                  Act('Read & check again', () => attempt(() async => show((await api.post('$path/recheck')).m('lead')), ok: 'Checked again'), icon: Icons.refresh),
                ],
              ),
            ),
            if (matches.isNotEmpty) Panel(title: 'What we found', flush: true, child: Rows([for (final m in matches) match(m)])),
            Panel(
              title: 'What the customer wants',
              subtitle: 'Read by AI, correct it if needed',
              action: 'Edit',
              onAction: () => editRequest(l),
              child: Column(
                children: [
                  Field('Car', carOf(l.m('car'))),
                  Field('VIN', l.m('car').s('vin')),
                  Field('Parts', l.s('partDescription')),
                  Field('Part numbers', l.ss('partNumbers').join(', ')),
                ],
              ),
            ),
            Panel(
              title: 'Notes for the team',
              action: 'Edit',
              onAction: () async {
                final r = await editFields(context, 'Notes for the team', {'notes': ('Notes', l.s('notes'))}, long: true);
                if (r != null && r.isNotEmpty) await patch(r, 'Notes saved');
              },
              child: Text(l.s('notes').isEmpty ? 'No notes yet.' : l.s('notes'), style: T.body),
            ),
            Panel(
              title: "Customer's messages (${messages.length})",
              flush: true,
              child: Rows([
                for (final m in messages.reversed)
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 10, 16, 10),
                    child: SizedBox(
                      width: double.infinity,
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [Text(m.s('text').isEmpty ? '[${m.s('type')}]' : m.s('text'), style: T.body), Text(dateTime(m['at']), style: T.small)],
                      ),
                    ),
                  ),
              ], empty: 'No messages.'),
            ),
          ]);
        },
      ),
    ),
  );

  Widget match(J m) {
    final (sure, color) = switch (m.s('confidence')) {
      'high' => ('Match', C.green),
      'medium' => ('Likely', C.amber),
      _ => ('Maybe', C.soft),
    };
    final warn = joined([if (m['yearOk'] == false) 'year not covered', if (m.s('positionConflict').isNotEmpty) 'wrong side (${m.s('positionConflict')})']);
    return ListTile(
      onTap: m.s('url').isEmpty ? null : () => openOutside(m.s('url')),
      title: Text(m.s('title'), style: T.body.copyWith(fontWeight: FontWeight.w600, color: C.ink)),
      subtitle: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(joined(['${m.s('source') == 'ebay' ? 'eBay' : 'Vendor'}, ${m.s('where')}', m.s('condition'), m.s('position'), if (m['leadTimeDays'] != null) '${m['leadTimeDays']} days']), style: T.small),
          if (warn.isNotEmpty) Text(warn, style: T.small.copyWith(color: C.red)),
          if (m.s('reason').isNotEmpty) Text(m.s('reason'), style: T.small),
          const SizedBox(height: 4),
          Tag(sure, color: color),
        ],
      ),
      trailing: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          Text(m['price'] == null ? '—' : money(m.n('price'), m.s('currency')), style: T.name),
          Text('Qty ${m['quantity'] ?? (m.b('inStock') ? 'yes' : '0')}', style: T.small),
          if (m['cost'] != null) Text('cost ${money(m.n('cost'))}', style: T.small),
        ],
      ),
    );
  }
}

class Field extends StatelessWidget {
  const Field(this.label, this.value, {super.key});
  final String label, value;
  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 5),
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        SizedBox(width: 108, child: Text(label, style: T.small)),
        Expanded(child: SelectableText(value.isEmpty ? '—' : value, style: T.body.copyWith(color: C.ink))),
      ],
    ),
  );
}

/// A small form. Returns only what was changed; null = closed.
Future<Map<String, String>?> editFields(BuildContext context, String title, Map<String, (String label, String value)> fields, {bool long = false}) =>
    showModalBottomSheet(context: context, isScrollControlled: true, showDragHandle: true, builder: (_) => _EditFields(title: title, fields: fields, long: long));

class _EditFields extends StatefulWidget {
  const _EditFields({required this.title, required this.fields, required this.long});
  final String title;
  final Map<String, (String, String)> fields;
  final bool long;
  @override
  State<_EditFields> createState() => _EditFieldsState();
}

class _EditFieldsState extends State<_EditFields> {
  late final texts = {for (final f in widget.fields.entries) f.key: TextEditingController(text: f.value.$2)};
  @override
  void dispose() {
    for (final t in texts.values) {
      t.dispose();
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => SingleChildScrollView(
    padding: EdgeInsets.fromLTRB(20, 0, 20, 20 + MediaQuery.viewInsetsOf(context).bottom + MediaQuery.paddingOf(context).bottom),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(widget.title, style: T.h2),
        const SizedBox(height: 14),
        for (final f in widget.fields.entries)
          Padding(
            padding: const EdgeInsets.only(bottom: 10),
            child: TextField(controller: texts[f.key], minLines: widget.long ? 4 : 1, maxLines: widget.long ? 10 : 2, decoration: InputDecoration(labelText: f.value.$1)),
          ),
        const SizedBox(height: 4),
        FilledButton(
          onPressed: () => Navigator.pop(context, {
            for (final f in widget.fields.entries)
              if (texts[f.key]!.text.trim() != f.value.$2.trim()) f.key: texts[f.key]!.text.trim(),
          }),
          child: const Text('Save'),
        ),
      ],
    ),
  );
}
