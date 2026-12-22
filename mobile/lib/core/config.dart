/// RideX API configuration.
///
/// Default points at the production VPS (nginx → API).
/// Override: `flutter run --dart-define=API_BASE_URL=http://10.0.2.2:8000` (emulator)
class ApiConfig {
  ApiConfig._();

  /// Production host (Oracle VPS via HTTPS / sslip.io).
  static const String lanHost = '130.210.24.87.sslip.io';

  static const String apiBaseUrl = String.fromEnvironment(
    'API_BASE_URL',
    defaultValue: 'https://130.210.24.87.sslip.io',
  );

  static const String apiPrefix = '/api/v1';

  static String get restBaseUrl => '$apiBaseUrl$apiPrefix';

  static String get wsBaseUrl {
    final uri = Uri.parse(apiBaseUrl);
    final scheme = uri.scheme == 'https' ? 'wss' : 'ws';
    return uri.replace(scheme: scheme).toString().replaceAll(RegExp(r'/$'), '');
  }

  // The access token goes in the Authorization header, never in the URL.
  static String rideWsUrl(String rideId) => '$wsBaseUrl/ws/rides/$rideId';

  static String get locationShareWsUrl => '$wsBaseUrl/ws/location-shares';
}
