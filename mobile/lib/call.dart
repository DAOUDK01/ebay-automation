/// Calls go out on this phone's own dialer; the Hub keeps who was called and what came of it.
library;

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'api.dart';
import 'ui.dart';
import 'util.dart';

const phone = MethodChannel('hub/web');

const callStatus = {
  'active': ('Not finished', C.soft),
  'answered': ('Answered', C.green),
  'no_answer': ('No answer', C.amber),
  'busy': ('Busy', C.amber),
  'failed': ("Didn't go through", C.red),
  'cancelled': ('Cancelled', C.soft),
  'missed': ('Missed', C.red),
};
const outcomes = {
  'interested': 'Interested',
  'wants_price': 'Wants a price',
  'call_back': 'Call back later',
  'not_interested': 'Not interested',
  'wrong_number': 'Wrong number',
  'other': 'Other',
};

class CallButton extends StatelessWidget {
  const CallButton(this.number, {super.key, this.name = ''});
  final String number, name;
  @override
  Widget build(BuildContext context) => number.isEmpty
      ? const SizedBox.shrink()
      : IconButton(tooltip: 'Call ${name.isEmpty ? number : name}', icon: const Icon(Icons.phone_outlined, color: C.green), onPressed: () => startCall(context, number));
}

/// Registers the call, opens the dialer, then asks how it went.
Future<void> startCall(BuildContext context, String number) async {
  final J made;
  try {
    made = await api.post('/calls', {'number': number, 'direction': 'out', 'via': 'mobile', 'agent': api.me?.name ?? ''});
  } on ApiError catch (e) {
    return toast(e.message, error: true); // for example: this customer asked not to be called
  }
  final id = made.m('call').s('id');
  var dialed = false;
  try {
    // the phone's own dialer, without asking "Phone or Zoom?" each time
    dialed = await phone.invokeMethod<bool>('dial', made.s('tel')) ?? false;
  } catch (_) {
    /* no dialer */
  }
  if (!dialed) {
    await attempt(() => api.post('/calls/$id/ended', {'status': 'cancelled'}));
    return toast('This phone cannot make calls.', error: true);
  }
  if (!context.mounted) return;
  await showModalBottomSheet<void>(context: context, isScrollControlled: true, isDismissible: false, enableDrag: false, builder: (_) => AfterCall(id: id, number: number, contact: made.m('contact')));
}

class AfterCall extends StatefulWidget {
  const AfterCall({super.key, required this.id, required this.number, required this.contact});
  final String id, number;
  final J contact;
  @override
  State<AfterCall> createState() => _AfterCallState();
}

class _AfterCallState extends State<AfterCall> {
  String status = '', outcome = '', next = '';
  final note = TextEditingController(), name = TextEditingController();

  @override
  void dispose() {
    note.dispose();
    name.dispose();
    super.dispose();
  }

  Future<void> ended(String how) async {
    final ok = await attempt(() => api.post('/calls/${widget.id}/ended', {'status': how}));
    if (!ok || !mounted) return;
    if (how == 'cancelled') return Navigator.pop(context);
    setState(() => status = how);
  }

  bool get known => widget.contact.isNotEmpty;
  bool get canSave => !known && widget.number.replaceAll(RegExp(r'\D'), '').length >= 7;

  Future<void> save() async {
    final ok = await attempt(() async {
      var customer = widget.contact.s('type') == 'customer';
      if (canSave && name.text.trim().isNotEmpty) {
        await api.post('/calls/${widget.id}/customer', {'name': name.text.trim()});
        customer = true;
      }
      final text = note.text.trim();
      if (outcome.isNotEmpty || text.isNotEmpty || (customer && next.isNotEmpty)) {
        await api.patch('/calls/${widget.id}', {
          if (outcome.isNotEmpty) 'outcome': outcome,
          'note': text,
          if (customer && next.isNotEmpty) ...{'followUpOn': next, 'followUpNote': text.length > 300 ? text.substring(0, 300) : text},
        });
      }
    }, ok: 'Call saved');
    if (ok && mounted) Navigator.pop(context);
  }

  @override
  Widget build(BuildContext context) {
    final who = known ? widget.contact.s('name') : widget.number;
    return PopScope(
      canPop: false,
      child: SafeArea(
        child: SingleChildScrollView(
          padding: EdgeInsets.fromLTRB(20, 20, 20, 20 + MediaQuery.viewInsetsOf(context).bottom),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(who, style: T.h2),
              if (known) Text(joined([widget.number, widget.contact.s('detail')]), style: T.small),
              const SizedBox(height: 16),
              if (status.isEmpty) ...[
                const Text('Did they answer?', style: T.name),
                const SizedBox(height: 10),
                Row(
                  children: [
                    Expanded(child: Act('Yes', () => ended('answered'), main: true)),
                    const SizedBox(width: 10),
                    Expanded(child: Act('No', () => ended('no_answer'))),
                  ],
                ),
                TextButton(onPressed: () => ended('cancelled'), child: const Text("I didn't call")),
              ] else ...[
                const Text('What came of it?', style: T.name),
                const SizedBox(height: 8),
                Wrap(
                  spacing: 8,
                  children: [
                    for (final o in outcomes.entries) ChoiceChip(label: Text(o.value), selected: outcome == o.key, onSelected: (_) => setState(() => outcome = outcome == o.key ? '' : o.key)),
                  ],
                ),
                const SizedBox(height: 10),
                TextField(controller: note, maxLength: 1000, minLines: 2, maxLines: 4, decoration: const InputDecoration(labelText: 'Note')),
                if (canSave) TextField(controller: name, maxLength: 120, decoration: const InputDecoration(labelText: 'Save as a new customer: name')),
                DayField(label: 'Follow up on', value: next, onPick: (d) => setState(() => next = d)),
                const SizedBox(height: 16),
                Act('Save', save, main: true),
                TextButton(onPressed: () => Navigator.pop(context), child: const Text('Skip')),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

class DayField extends StatelessWidget {
  const DayField({super.key, required this.label, required this.value, required this.onPick});
  final String label, value;
  final void Function(String day) onPick;
  @override
  Widget build(BuildContext context) => InkWell(
    borderRadius: BorderRadius.circular(10),
    onTap: () async {
      final now = nowPk(), today = DateTime(now.year, now.month, now.day);
      final set = DateTime.tryParse(value);
      final d = await showDatePicker(context: context, initialDate: set == null || set.isBefore(today) ? today : set, firstDate: today, lastDate: today.add(const Duration(days: 730)));
      if (d != null) onPick(isoDay(d));
    },
    child: InputDecorator(
      isEmpty: value.isEmpty,
      decoration: InputDecoration(
        labelText: label,
        suffixIcon: value.isEmpty ? const Icon(Icons.event_outlined, size: 20) : IconButton(tooltip: 'Remove the date', icon: const Icon(Icons.close, size: 18), onPressed: () => onPick('')),
      ),
      child: value.isEmpty ? null : Text(dayText(value)),
    ),
  );
}
