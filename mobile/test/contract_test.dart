import 'dart:convert';
import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:ridex/core/errors.dart';
import 'package:ridex/core/providers.dart';
import 'package:ridex/data/api/api_client.dart';
import 'package:ridex/data/api/friends_repository.dart';
import 'package:ridex/data/api/posts_repository.dart';
import 'package:ridex/data/api/rides_repository.dart';
import 'package:ridex/data/api/shares_repository.dart';
import 'package:ridex/data/local/location_buffer.dart';
import 'package:ridex/data/ws/ws_client.dart';
import 'package:ridex/features/auth/application/auth_notifier.dart';
import 'package:ridex/features/auth/presentation/auth_validators.dart';
import 'package:ridex/services/background_location_service.dart';
import 'package:ridex/services/location_service.dart';
import 'package:ridex/shared/ui/rx_stats.dart';
import 'package:shared_preferences/shared_preferences.dart';

const _user = {
  'id': 'u1',
  'username': 'alex',
  'display_name': 'Alex Driver',
  'avatar_path': null,
};

class _FakeLocation extends LocationService {
  @override
  Future<bool> requestPermissions() async => true;

  @override
  Stream<Position> getPositionStream(
          {Duration interval = const Duration(seconds: 2)}) =>
      const Stream.empty();
}

class _FakeBuffer extends LocationBuffer {
  @override
  Future<void> syncAll({
    required Future<void> Function(String, String, List<LocationPointDto>)
        flushBatch,
  }) async {}
}

ApiClient _api(Future<http.Response> Function(http.Request) handler) =>
    ApiClient(
      client: MockClient(handler),
      readAccessToken: () async => 'token',
      readRefreshToken: () async => null,
      writeTokens: (_, __) async {},
      clearTokens: () async {},
    );

http.Response _json(Object body) => http.Response(jsonEncode(body), 200);

BackgroundLocationService _tracker(ApiClient api) => BackgroundLocationService(
      buffer: _FakeBuffer(),
      ridesRepository: RidesRepository(api),
      sharesRepository: SharesRepository(api),
      locationService: _FakeLocation(),
    );

const _share = {
  'id': 's1',
  'owner_id': 'u1',
  'duration': '1h',
  'is_active': true,
};

void main() {
  group('validators', () {
    test('email', () {
      expect(validateEmail('alex@ridex.local'), isNull);
      expect(validateEmail('nope'), isNotNull);
      expect(validateEmail(''), isNotNull);
    });
    test('username mirrors server rule', () {
      expect(validateUsername('alex_92.k'), isNull);
      expect(validateUsername('Alex'), isNull); // lower-cased before check
      expect(validateUsername('ab'), isNotNull);
      expect(validateUsername('has space'), isNotNull);
    });
    test('password length', () {
      expect(validatePassword('1234567'), isNotNull);
      expect(validatePassword('12345678'), isNull);
    });
  });

  group('API contract parsing', () {
    test('ride hides codes for non-participants', () {
      final ride = RideDto.fromJson({
        'id': 'r1',
        'host_id': 'u1',
        'host': _user,
        'title': 'Sunday run',
        'visibility': 'public',
        'status': 'live',
        'join_code': null,
        'invite_token': null,
        'participant_count': 3,
        'is_participant': false,
        'participants': [],
      });
      expect(ride.joinCode, isNull);
      expect(ride.isLive, isTrue);
      expect(ride.participantCount, 3);
      expect(ride.host?.displayName, 'Alex Driver');
    });

    test('participant status-only update keeps position', () {
      final p = ParticipantDto.fromJson({
        'user_id': 'u2',
        'status': 'riding',
        'lat': 12.9,
        'lon': 77.6,
        'user': _user,
      });
      final updated = p.copyWith(status: 'paused');
      expect(updated.lat, 12.9);
      expect(updated.status, 'paused');
      expect(participantStatusLabel('reached'), 'Arrived');
    });

    test('friend request carries the other party', () {
      final f = FriendshipDto.fromJson({
        'id': 'f1',
        'requester_id': 'u2',
        'addressee_id': 'u1',
        'status': 'pending',
        'created_at': '2026-11-03T10:00:00Z',
        'user': _user,
      });
      expect(f.user?.username, 'alex');
    });

    test('search result friendship state', () {
      final r = UserSearchResultDto.fromJson({..._user, 'friendship': 'incoming'});
      expect(r.friendship, FriendshipState.incoming);
    });

    test('feed page with cursor and like result', () {
      final feed = PostFeedDto.fromJson({
        'posts': [
          {
            'id': 'p1',
            'author_id': 'u1',
            'author': _user,
            'like_count': 2,
            'comment_count': 1,
            'created_at': '2026-11-03T10:00:00Z',
            'images': [
              {'id': 'i1', 'file_path': 'posts/a.jpg', 'thumb_path': 'thumbnails/a.jpg', 'sort_order': 0},
            ],
            'liked_by_me': true,
          }
        ],
        'next_cursor': '2026-11-03T10:00:00.123Z',
      });
      expect(feed.posts.single.images.single.thumbPath, 'thumbnails/a.jpg');
      expect(feed.nextCursor, isNotNull);
      final like = LikeResultDto.fromJson({'liked': false, 'like_count': 1});
      expect(like.liked, isFalse);
    });

    test('shares list finds my active share', () {
      final list = LocationSharesListDto.fromJson({
        'mine': [
          {'id': 's0', 'owner_id': 'u1', 'duration': '1h', 'is_active': false},
          {
            'id': 's1',
            'owner_id': 'u1',
            'duration': 'indefinite',
            'is_active': true,
            'grants': [
              {'friend_user_id': 'u2', 'friend': _user, 'revoked_at': null},
            ],
          },
        ],
        'shared_with_me': [],
      });
      expect(list.activeMine?.id, 's1');
      expect(list.activeMine?.durationLabel, 'Until stopped');
      expect(list.activeMine?.grants.single.isActive, isTrue);
    });
  });

  group('live tracking', () {
    test('an ended drive stops with no screen, a running share keeps GPS',
        () async {
      var shareActive = true;
      final bg = _tracker(_api((request) async =>
          request.url.path.endsWith('/rides/r1')
              ? _json({
                  'id': 'r1',
                  'host_id': 'u1',
                  'status': 'ended',
                  'is_participant': true,
                })
              : _json({
                  'mine': [
                    {..._share, 'is_active': shareActive}
                  ],
                })));
      await bg.startForRide(rideId: 'r1');
      await bg.startForShare(shareId: 's1');

      await bg.reconcile();
      expect(bg.activeRideId, isNull);
      expect(bg.activeShareId, 's1');
      expect(bg.isTracking, isTrue);

      shareActive = false;
      await bg.reconcile();
      expect(bg.isTracking, isFalse);
    });

    test('an expired share stops GPS even when offline', () async {
      final bg = _tracker(_api((_) async => throw http.ClientException('x')));
      await bg.startForShare(
        shareId: 's1',
        expiresAt: DateTime.now().add(const Duration(milliseconds: 50)),
      );
      expect(bg.isTracking, isTrue);
      await Future<void>.delayed(const Duration(milliseconds: 200));
      expect(bg.isTracking, isFalse);
    });

    test('sockets send the token as a header, not in the URL', () async {
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(() => server.close(force: true));
      final request = server.first;
      final client = RideXWsClient(
        url: 'ws://127.0.0.1:${server.port}/ws/location-shares',
        tokenProvider: () async => 'secret',
      );
      final connecting = client.connect(onMessage: (_) {});

      final received = await request;
      expect(received.headers.value('authorization'), 'Bearer secret');
      expect(received.uri.query, isEmpty);

      final socket = await WebSocketTransformer.upgrade(received);
      await connecting;
      await client.disconnect();
      await socket.close();
    });
  });

  group('logout', () {
    Future<List<String>> logout({required bool offline}) async {
      SharedPreferences.setMockInitialValues({
        'ridex_access_token': 'a',
        'ridex_refresh_token': 'r',
        'ridex_user_json': jsonEncode(_user),
      });
      final calls = <String>[];
      final container = ProviderContainer(overrides: [
        locationBufferProvider.overrideWithValue(_FakeBuffer()),
        apiClientProvider.overrideWithValue(_api((request) async {
          if (offline) throw http.ClientException('offline');
          calls.add('${request.method} ${request.url.path}');
          return _json(request.url.path.endsWith('/location-shares')
              ? {
                  'mine': [_share]
                }
              : {});
        })),
      ]);
      addTearDown(container.dispose);
      final auth = container.read(authNotifierProvider.notifier);
      await Future<void>.delayed(const Duration(milliseconds: 50));
      await auth.logout();
      expect(container.read(authNotifierProvider).status,
          AuthStatus.unauthenticated);
      return calls;
    }

    test('ends my share before the session', () async {
      final calls = await logout(offline: false);
      final stop = calls.indexOf('POST /api/v1/location-shares/s1/stop');
      expect(stop, isNot(-1));
      expect(stop, lessThan(calls.indexOf('POST /api/v1/auth/logout')));
    });

    test('still signs out offline', () async {
      await logout(offline: true);
    });
  });

  group('errors', () {
    test('friendly messages', () {
      expect(friendlyError(ApiException(statusCode: 409, body: '{"detail":"username taken"}')),
          'username taken');
      expect(friendlyError(ApiException(statusCode: 502, body: '')),
          contains('trouble'));
      expect(isOfflineError(NetworkException('x')), isTrue);
    });
  });

  group('formatters', () {
    test('duration', () {
      expect(formatDuration(65), '01:05');
      expect(formatDuration(3725), '1:02:05');
    });
    test('distance', () {
      expect(formatDistanceMeters(850), '850 m');
      expect(formatDistanceMeters(2500), '2.5 km');
      expect(formatDistanceMeters(null), '—');
    });
  });
}
