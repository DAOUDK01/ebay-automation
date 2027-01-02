import 'dart:async';

import 'package:material_ui/material_ui.dart';

import '../api.dart';
import '../location.dart';
import '../ui.dart';
import '../util.dart';
import '../web.dart';
import 'calls.dart';
import 'crm.dart';
import 'dashboard.dart';
import 'inventory.dart';
import 'leads.dart';
import 'quotes.dart';
import 'service.dart';
import 'team.dart';

class Section {
  const Section(this.label, this.icon, this.page, [this.about = '']);
  final String label, about;
  final IconData icon;
  final Widget Function() page;
}

/// The pages of a person, the first ones in the bar at the bottom. The server refuses the rest anyway.
List<Section> sectionsOf(bool admin) => [
  Section('Dashboard', Icons.space_dashboard_outlined, () => const DashboardPage()),
  if (admin) Section('Service', Icons.headset_mic_outlined, () => const ServicePage(), 'Customers of your eBay accounts'),
  Section('Leads', Icons.inbox_outlined, () => const LeadsPage(), 'WhatsApp part requests'),
  Section('CRM', Icons.people_outline, () => const CrmPage(), 'Customers and follow-ups'),
  Section('Calls', Icons.phone_outlined, () => const CallsPage(), 'Who to call, and every call made'),
  Section('Inventory', Icons.warehouse_outlined, () => const InventoryPage(), 'Find a part in all stores and at vendors'),
  Section('Quotations', Icons.description_outlined, () => const QuotesPage(), 'Quotations and tax invoices'),
  if (admin) Section('Team', Icons.how_to_reg_outlined, () => const TeamPage(), 'Who is working now'),
];

/// Lets a page inside open another section ("All my follow-ups").
class HomeNav extends InheritedWidget {
  const HomeNav({super.key, required this.open, required super.child});
  final void Function(String label) open;
  static void Function(String) of(BuildContext context) => context.getInheritedWidgetOfExactType<HomeNav>()?.open ?? (_) {};
  @override
  bool updateShouldNotify(HomeNav old) => false;
}

class Home extends StatefulWidget {
  const Home({super.key});
  @override
  State<Home> createState() => _HomeState();
}

class _HomeState extends State<Home> with WidgetsBindingObserver {
  final me = api.me!;
  late final sections = sectionsOf(me.admin);
  late final inBar = sections.take(4).toList();
  int at = 0;
  Timer? timer;
  DateTime seen = DateTime(2000);

  /// what waits: answers promised (member), or team alerts and unread eBay messages (admin)
  int waiting = 0, unread = 0;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    look();
    sharing.sync();
    timer = Timer.periodic(const Duration(seconds: 60), (_) => WidgetsBinding.instance.lifecycleState == AppLifecycleState.resumed ? look() : null);
  }

  @override
  void dispose() {
    timer?.cancel();
    sharing.stop();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state != AppLifecycleState.resumed) return;
    look();
    sharing.sync();
  }

  Future<void> look() async {
    try {
      if (me.admin) {
        final r = await Future.wait([api.get('/team/alerts'), api.get('/service')]);
        waiting = r[0].n('unread').toInt();
        unread = r[1].n('unread').toInt();
      } else {
        final due = (await api.get('/team/promises')).l('promises').where((p) => p.b('due')).length;
        if (due > waiting) toast(due == 1 ? 'A customer is still waiting for the answer you promised' : '$due customers are still waiting for an answer you promised');
        waiting = due;
      }
      if (mounted) setState(() {});
    } catch (_) {
      /* the pages say when the server can't be reached */
    }
  }

  /// The admin sees when a member last used the Hub: at most once a minute, while checked in.
  void used(PointerDownEvent _) {
    if (DateTime.now().difference(seen).inSeconds < 60 || api.cache['/team/me']?.s('status') != 'active') return;
    seen = DateTime.now();
    api.post('/team/me/seen').ignore();
  }

  void open(String label) {
    final i = inBar.indexWhere((s) => s.label == label);
    if (i >= 0) return setState(() => at = i);
    final s = sections.firstWhere((s) => s.label == label);
    go(context, Scaffold(appBar: AppBar(title: Text(s.label)), body: s.page()));
  }

  void openBell() => go(context, me.admin ? const AlertsPage() : const PromisesPage());

  @override
  Widget build(BuildContext context) => Listener(
    behavior: HitTestBehavior.translucent,
    onPointerDown: used,
    child: HomeNav(
      open: open,
      child: PopScope(
        canPop: at == 0,
        onPopInvokedWithResult: (done, _) => done ? null : setState(() => at = 0),
        child: Scaffold(
          appBar: AppBar(
            title: Text(at < inBar.length ? inBar[at].label : 'More'),
            actions: [
              IconButton(tooltip: 'Find a part', icon: const Icon(Icons.search), onPressed: () => open('Inventory')),
              IconButton(
                tooltip: me.admin ? 'Team alerts' : 'Promised answers',
                icon: Badge(isLabelVisible: waiting > 0, label: Text('$waiting'), child: const Icon(Icons.notifications_outlined)),
                onPressed: openBell,
              ),
              const SizedBox(width: 4),
            ],
          ),
          body: at < inBar.length ? KeyedSubtree(key: ValueKey(at), child: inBar[at].page()) : More(sections: sections.skip(4).toList(), open: open),
          bottomNavigationBar: NavigationBar(
            selectedIndex: at,
            onDestinationSelected: (i) => setState(() => at = i),
            destinations: [
              for (final s in inBar)
                NavigationDestination(
                  icon: s.label == 'Service' && unread > 0 ? Badge(label: Text('$unread'), child: Icon(s.icon)) : Icon(s.icon),
                  label: s.label,
                ),
              const NavigationDestination(icon: Icon(Icons.menu), label: 'More'),
            ],
          ),
        ),
      ),
    ),
  );
}

class More extends StatelessWidget {
  const More({super.key, required this.sections, required this.open});
  final List<Section> sections;
  final void Function(String) open;

  @override
  Widget build(BuildContext context) {
    final me = api.me!;
    Widget row(IconData icon, String label, String about, VoidCallback onTap) => ListTile(
      leading: Icon(icon, color: C.text),
      title: Text(label, style: T.name),
      subtitle: about.isEmpty ? null : Text(about, style: T.small),
      trailing: const Icon(Icons.chevron_right, color: C.soft),
      onTap: onTap,
    );
    Widget web(IconData icon, String label, String about, String path) => row(icon, label, about, () => openWeb(context, path, label));
    return PageList([
      Panel(flush: true, child: Rows([for (final s in sections) row(s.icon, s.label, s.about, () => open(s.label))])),
      Panel(
        title: 'More tools',
        subtitle: 'These open as pages of the website, already signed in',
        flush: true,
        child: Rows([
          web(Icons.directions_car_outlined, 'Parts for a vehicle', 'Everything we have for a car', '/inventory/vehicle'),
          web(Icons.checklist, 'Bulk lookup', 'Check many part numbers at once', '/inventory/bulk'),
          web(Icons.sell_outlined, 'eBay listings', 'All listings of all stores', '/inventory/listings'),
          if (me.admin) ...[
            web(Icons.storefront_outlined, 'All stores', 'Orders, listings, returns, promotions, finances', '/stores'),
            web(Icons.local_shipping_outlined, 'Vendors', 'Vendor stock lists', '/inventory/vendors'),
            web(Icons.insights_outlined, 'Team progress', 'Deals and work per agent', '/customers'),
            web(Icons.bar_chart, 'CRM reports', '', '/customers/reports'),
            web(Icons.summarize_outlined, 'Attendance summary', '', '/team/summary'),
            web(Icons.schedule, 'Shifts', 'Times, days off and who is in which shift', '/team/shifts'),
            web(Icons.manage_accounts_outlined, 'Users', 'Who can sign in', '/users'),
            web(Icons.tune, 'WATI & team settings', '', '/leads/settings'),
            web(Icons.dialpad, 'Phone settings', '', '/calls/settings'),
            web(Icons.receipt_long_outlined, 'Quotation settings', '', '/quotes/settings'),
          ],
        ]),
      ),
      Panel(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(me.name.isEmpty ? me.email : me.name, style: T.name),
            Text(joined([me.email, me.admin ? 'Admin' : 'WATI member']), style: T.small),
            const SizedBox(height: 12),
            Act('Sign out', () async {
              final working = api.cache['/team/me']?.s('status') == 'active';
              if (await confirm(context, 'Sign out?', text: working ? 'You are still checked in. Signing out does not check you out.' : '', yes: 'Sign out')) await api.logout();
            }, icon: Icons.logout),
          ],
        ),
      ),
      const Center(child: Text('PartsBazar360 Hub 1.1.0', style: T.small)),
    ]);
  }
}
