#import <AVFoundation/AVFoundation.h>
#import <React/RCTBridgeModule.h>
#import <React/RCTEventEmitter.h>

#import "AmarWaveRinging.h"

/** What JavaScript uses of AmarWaveRinging. */
@interface AmarWaveCall : RCTEventEmitter <RCTBridgeModule>
@end

@implementation AmarWaveCall {
  BOOL _heard;
}

RCT_EXPORT_MODULE()

- (instancetype)init {
  if (self = [super init]) [AmarWaveCall smallFirstPacket];
  return self;
}

/**
 * [LivekitReactNative setup] puts the start of the encryption into the first packets, and they
 * get bigger than 512 bytes. The media server closes a TCP connection that starts so, and in a
 * network without UDP no call connects (github.com/livekit/livekit/issues/5423).
 * By name, because an app without calls has no LiveKit. first.ts makes this run early enough.
 */
+ (void)smallFirstPacket {
  Class type = NSClassFromString(@"LKRNWebRTCModuleOptions");
  if (![type respondsToSelector:@selector(sharedInstance)]) return;
  id options = [type performSelector:@selector(sharedInstance)];
  if (![options respondsToSelector:@selector(fieldTrials)] || ![options respondsToSelector:@selector(setFieldTrials:)]) return;
  NSDictionary *trials = [options valueForKey:@"fieldTrials"];
  if (trials[@"WebRTC-IceHandshakeDtls"] == nil) return;
  NSMutableDictionary *others = [trials mutableCopy];
  [others removeObjectForKey:@"WebRTC-IceHandshakeDtls"];
  [options setValue:others forKey:@"fieldTrials"];
}

+ (BOOL)requiresMainQueueSetup { return NO; }
- (dispatch_queue_t)methodQueue { return dispatch_get_main_queue(); }

- (NSArray<NSString *> *)supportedEvents {
  return @[@"AmarWaveCallToken", @"AmarWaveCallAnswer", @"AmarWaveCallMute", @"AmarWaveCallHangUp"];
}

- (void)startObserving {
  _heard = YES;
  __weak AmarWaveCall *weak = self; // another one comes when JavaScript starts again
  dispatch_async(dispatch_get_main_queue(), ^{
    AmarWaveRinging.shared.tell = ^(NSString *event, id body) {
      AmarWaveCall *me = weak;
      if (me && me->_heard) [me sendEventWithName:event body:body];
    };
  });
}

- (void)stopObserving { _heard = NO; }

RCT_EXPORT_METHOD(setRinging:(nullable NSString *)api texts:(nullable NSDictionary *)texts) {
  NSMutableDictionary *known = [NSMutableDictionary dictionary];
  for (NSString *name in texts) { // null cannot be stored
    if ([texts[name] isKindOfClass:NSString.class]) known[name] = texts[name];
  }
  [AmarWaveRinging.shared setApi:api texts:known];
}

RCT_EXPORT_METHOD(setNames:(NSDictionary *)names) {
  NSMutableDictionary *known = [NSMutableDictionary dictionary];
  for (NSString *user in names) {
    if ([names[user] isKindOfClass:NSString.class]) known[user] = names[user];
  }
  [AmarWaveRinging.shared setNames:known];
}

RCT_EXPORT_METHOD(token:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  resolve(AmarWaveRinging.shared.token);
}

RCT_EXPORT_METHOD(ring:(NSDictionary *)call resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  [AmarWaveRinging.shared ring:call done:^(BOOL rings) { resolve(@(rings)); }];
}

RCT_EXPORT_METHOD(takeAnswered:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  NSDictionary *call = AmarWaveRinging.shared.takeAnswered;
  NSData *text = call ? [NSJSONSerialization dataWithJSONObject:call options:0 error:nil] : nil;
  resolve(text ? [[NSString alloc] initWithData:text encoding:NSUTF8StringEncoding] : nil);
}

RCT_EXPORT_METHOD(over:(NSString *)callId reason:(NSString *)reason) {
  [AmarWaveRinging.shared over:callId reason:reason];
}

RCT_EXPORT_METHOD(setMuted:(BOOL)muted) {
  [AmarWaveRinging.shared setMuted:muted];
}

/** Does the sound go to something other than the iPhone itself? */
RCT_EXPORT_METHOD(hasHeadset:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  NSSet *own = [NSSet setWithObjects:AVAudioSessionPortBuiltInReceiver, AVAudioSessionPortBuiltInSpeaker, nil];
  BOOL other = NO;
  for (AVAudioSessionPortDescription *port in AVAudioSession.sharedInstance.currentRoute.outputs) {
    if (![own containsObject:port.portType]) other = YES;
  }
  resolve(@(other));
}

@end
