/// While somebody is checked in, the phone tells the Hub where it is every few minutes, also with the screen off.
/// Android shows a notification for as long as it does.
library;

import 'dart:async';

import 'package:geolocator/geolocator.dart';
import 'package:material_ui/material_ui.dart';

import 'api.dart';
import 'call.dart' show phone;

final sharing = LocationSharing();

class LocationSharing extends ChangeNotifier {
  static const every = Duration(minutes: 5);
  StreamSubscription<Position>? _places;
  Timer? _retry;
  bool _busy = false;

  /// asked for the permission since the app was opened: once is enough
  bool _asked = false;
  DateTime _sentAt = DateTime(2000);

  bool get on => _places != null;

  /// Starts or stops, as the server says whether they are checked in. Never fails.
  Future<void> sync() async {
    if (_busy) return;
    _busy = true;
    try {
      if (api.me == null) return stop();
      final my = await api.get('/team/me');
      my['shift'] != null && my.s('status') == 'active' ? await _start() : stop();
    } catch (_) {
      /* no connection: the next time */
    } finally {
      _busy = false;
    }
  }

  void stop() {
    _places?.cancel();
    _places = null;
    _retry?.cancel();
    _retry = null;
    _sentAt = DateTime(2000);
    notifyListeners();
  }

  Future<void> _start() async {
    if (on) return;
    _retry ??= Timer.periodic(every, (_) => on ? null : sync());
    var p = await Geolocator.checkPermission();
    if (p == LocationPermission.denied && !_asked) {
      _asked = true;
      p = await Geolocator.requestPermission();
    }
    if (p == LocationPermission.denied || p == LocationPermission.deniedForever) return _send({'error': 'denied'});
    if (!await Geolocator.isLocationServiceEnabled()) return _send({'error': 'unavailable'});
    await phone.invokeMethod('notify');
    if (api.me == null) return;
    _places = Geolocator.getPositionStream(
      locationSettings: AndroidSettings(
        accuracy: LocationAccuracy.high,
        distanceFilter: 0,
        intervalDuration: every,
        foregroundNotificationConfig: const ForegroundNotificationConfig(
          notificationTitle: 'You are checked in',
          notificationText: 'Your location is shared with your admin until you check out.',
          notificationChannelName: 'Location while checked in',
          setOngoing: true,
        ),
      ),
    ).listen(_found, onError: (_) => _lost(), onDone: _lost);
    notifyListeners();
  }

  void _found(Position at) {
    // other apps asking for the location can make them come faster
    if (DateTime.now().difference(_sentAt) < every - const Duration(seconds: 30)) return;
    _send({'lat': at.latitude, 'lng': at.longitude, 'accuracy': at.accuracy.round().clamp(0, 100000000)});
  }

  /// location was switched off on the phone; the timer looks again
  void _lost() {
    if (!on) return;
    _places?.cancel();
    _places = null;
    notifyListeners();
    _send({'error': 'unavailable'});
  }

  Future<void> _send(J place) async {
    final before = _sentAt;
    _sentAt = DateTime.now();
    try {
      await api.post('/team/me/location', place);
    } on ApiError catch (e) {
      _sentAt = before;
      // checked out on the website, or signed out
      if (e.status == 409 || e.status == 401) stop();
    }
  }
}
