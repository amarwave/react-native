// Tests of ios/AmarWaveRinging.m on the iPhone simulator. CallKit is an imitation: the
// real one shows calls only on a real iPhone.
#import "AmarWaveRinging.h"
#import <UIKit/UIKit.h>

static NSString *const API = @"http://localhost:4500";
static int failed = 0;
static void check(BOOL good, NSString *what) {
  printf("%s %s\n", good ? "PASS" : "FAIL", what.UTF8String);
  if (!good) failed++;
}
static void same(id a, id b, NSString *what) {
  check(a == b || [a isEqual:b], [a isEqual:b] || a == b ? what : [NSString stringWithFormat:@"%@: %@, expected %@", what, a, b]);
}
static void spin(NSTimeInterval seconds) { [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:seconds]]; }
static id ask(NSString *path, NSDictionary *body) {
  __block id answer; __block BOOL done = NO;
  NSMutableURLRequest *r = [NSMutableURLRequest requestWithURL:[NSURL URLWithString:[API stringByAppendingString:path]]];
  if (body) { r.HTTPMethod = @"POST"; r.HTTPBody = [NSJSONSerialization dataWithJSONObject:body options:0 error:nil]; }
  [[NSURLSession.sharedSession dataTaskWithRequest:r completionHandler:^(NSData *d, NSURLResponse *_, NSError *e) {
    answer = d ? [NSJSONSerialization JSONObjectWithData:d options:0 error:nil] : nil; done = YES; }] resume];
  while (!done) spin(0.02);
  return answer;
}
static NSArray *asked(NSString *what) {
  return [ask(@"/log", nil) filteredArrayUsingPredicate:[NSPredicate predicateWithFormat:@"SELF CONTAINS %@", what]];
}

@interface FakeProvider : NSObject
@property NSMutableArray *log;
@property NSUUID *last;
@property CXCallUpdate *update;
@property NSMutableSet *known;
@property NSInteger refuse;
@property BOOL silent;
@end
@implementation FakeProvider
- (instancetype)init { if (self = [super init]) { _log = [NSMutableArray array]; _known = [NSMutableSet set]; } return self; }
- (void)reportNewIncomingCallWithUUID:(NSUUID *)uuid update:(CXCallUpdate *)update completion:(void (^)(NSError *))completion {
  BOOL again = [self.known containsObject:uuid];
  NSInteger code = self.refuse ?: again ? CXErrorCodeIncomingCallErrorCallUUIDAlreadyExists : 0;
  [self.log addObject:again ? @"again" : code ? @"refused" : @"ring"];
  if (!code) { [self.known addObject:uuid]; self.last = uuid; self.update = update; }
  if (self.silent) return;
  NSError *error = code ? [NSError errorWithDomain:CXErrorDomainIncomingCall code:code userInfo:nil] : nil;
  dispatch_async(dispatch_get_global_queue(0, 0), ^{ completion(error); });
}
- (void)reportCallWithUUID:(NSUUID *)uuid endedAtDate:(NSDate *)date reason:(CXCallEndedReason)reason {
  [self.known removeObject:uuid];
  [self.log addObject:[NSString stringWithFormat:@"end %ld", (long)reason]];
}
@end

@interface FakePayload : NSObject
@property NSDictionary *dictionaryPayload;
@end
@implementation FakePayload @end

@interface TestRinging : AmarWaveRinging
@property FakeProvider *fake;
@property NSMutableArray *told, *asked;
@property BOOL cannot;
@end
@implementation TestRinging
- (CXProvider *)provider { return (CXProvider *)self.fake; }
- (BOOL)canRing { return !self.cannot; }
- (void)listen {}
- (void)request:(CXAction *)action { [self.asked addObject:action]; }
@end

static TestRinging *fresh(void) {
  TestRinging *r = [TestRinging new];
  r.fake = [FakeProvider new]; r.told = [NSMutableArray array]; r.asked = [NSMutableArray array];
  NSMutableArray *told = r.told;
  r.tell = ^(NSString *event, id body) { [told addObject:body ? [NSString stringWithFormat:@"%@ %@", event, body] : event]; };
  [r setApi:API texts:@{}];
  [r setNames:@{@"sara": @"Sara Khan"}];
  return r;
}
static NSDictionary *news(NSString *callId, int version) {
  return @{@"id": callId, @"video": @NO, @"by": @"sara", @"user": @"ali", @"key": @"KEY", @"version": @(version), @"seconds": @45};
}
static BOOL push(TestRinging *r, id call) {
  FakePayload *p = [FakePayload new]; p.dictionaryPayload = call ? @{@"aps": @{}, @"amarwave_call": call} : @{@"aps": @{}};
  __block BOOL done = NO;
  NSUInteger before = r.fake.log.count;
  [r pushRegistry:(PKPushRegistry *)r didReceiveIncomingPushWithPayload:(PKPushPayload *)p forType:PKPushTypeVoIP withCompletionHandler:^{ done = YES; }];
  BOOL atOnce = r.fake.log.count > before; // iOS wants it before this method returns
  spin(0.3);
  return atOnce && done;
}
static void answer(TestRinging *r) { [r provider:(CXProvider *)r.fake performAnswerCallAction:[[CXAnswerCallAction alloc] initWithCallUUID:r.fake.last]]; }

int main(void) { @autoreleasepool {
  TestRinging *r = fresh();
  check(push(r, news(@"a1", 1)), @"a push rings at once");
  same(r.fake.update.localizedCallerName, @"Sara Khan", @"with the name from the app");
  same(r.fake.update.remoteHandle.value, @"sara", @"and the user ID");
  same(asked(@"a1"), @[@"state a1 ali KEY"], @"asks AmarWave whether it still rings");
  check(push(r, news(@"a1", 1)), @"the same push again is shown to iOS too");
  __block BOOL rings = NO; [r ring:news(@"a1", 1) done:^(BOOL yes) { rings = yes; }];
  check(rings, @"the app hears that the iPhone rings already");
  same(r.fake.log, (@[@"ring", @"again"]), @"and it rings only once");
  same(r.takeAnswered, nil, @"nothing answered yet");
  ask(@"/set", @{@"id": @"a1", @"state": @"over"}); spin(2.6);
  same(r.fake.log.lastObject, @"end 2", @"the caller gave up: stops");
  check(push(r, news(@"a1", 1)) && r.fake.log.count == 5, @"a push that comes after that shows a call and ends it");
  check(push(r, news(@"a1", 3)) && [r.fake.log[5] isEqual:@"ring"], @"called into the same call again: rings");

  r = fresh();
  push(r, news(@"b1", 1)); ask(@"/set", @{@"id": @"b1", @"state": @"in"}); spin(2.6);
  same(r.fake.log.lastObject, @"end 4", @"answered on another device");
  push(r, news(@"b2", 1)); ask(@"/set", @{@"id": @"b2", @"state": @"rejected"}); spin(2.6);
  same(r.fake.log.lastObject, @"end 5", @"declined on another device");
  NSMutableDictionary *brief = [news(@"b3", 1) mutableCopy]; brief[@"seconds"] = @1;
  push(r, brief); spin(2.6);
  same(r.fake.log.lastObject, @"end 3", @"nobody answers");

  r = fresh();
  push(r, news(@"c1", 1)); answer(r);
  same(r.told, @[], @"answered: JavaScript waits for the sound");
  same(r.takeAnswered, nil, @"also when it has just started");
  same(AVAudioSession.sharedInstance.category, AVAudioSessionCategoryPlayAndRecord, @"the sound is prepared for a call");
  [r provider:(CXProvider *)r.fake didActivateAudioSession:AVAudioSession.sharedInstance];
  same(r.told, @[@"AmarWaveCallAnswer"], @"the sound is on: JavaScript answers");
  same(r.takeAnswered[@"id"], @"c1", @"it gets the call");
  same(r.takeAnswered, nil, @"only once");
  check(push(r, news(@"c2", 1)) && [r.fake.log.lastObject isEqual:@"end 2"], @"a second call during a call is shown and ended");
  [r ring:news(@"c3", 1) done:^(BOOL yes) { rings = yes; }];
  check(!rings, @"the app hears that a third one does not ring");
  [r provider:(CXProvider *)r.fake performSetMutedCallAction:[[CXSetMutedCallAction alloc] initWithCallUUID:r.fake.last muted:YES]];
  check(r.told.count == 1, @"that call is not the one of the mute button");
  [r setMuted:YES];
  check(r.asked.count == 1, @"muted in the app: CallKit is told");
  CXSetMutedCallAction *mute = r.asked[0];
  [r provider:(CXProvider *)r.fake performSetMutedCallAction:mute];
  check(r.told.count == 1, @"and the app does not hear its own change");
  [r provider:(CXProvider *)r.fake performSetMutedCallAction:[[CXSetMutedCallAction alloc] initWithCallUUID:mute.callUUID muted:NO]];
  same(r.told.lastObject, @"AmarWaveCallMute 0", @"unmuted on the lock screen");
  [r over:@"other" reason:@"ended"];
  check([r.fake.log.lastObject isEqual:@"end 2"] && r.fake.log.count == 3, @"the end of another call changes nothing");
  [r provider:(CXProvider *)r.fake performEndCallAction:[[CXEndCallAction alloc] initWithCallUUID:mute.callUUID]];
  same(r.told.lastObject, @"AmarWaveCallHangUp", @"hung up on the lock screen");
  spin(0.3);
  same(asked(@"reject c1"), @[], @"that is not a decline");

  r = fresh();
  push(r, news(@"d1", 1)); answer(r); spin(3.3);
  same(r.told, @[@"AmarWaveCallAnswer"], @"CallKit never turned on the sound: answers anyway");
  [r over:@"d1" reason:@"could not connect"];
  same(r.fake.log.lastObject, @"end 1", @"could not connect");

  r = fresh();
  push(r, news(@"e1", 1));
  [r provider:(CXProvider *)r.fake performEndCallAction:[[CXEndCallAction alloc] initWithCallUUID:r.fake.last]];
  spin(0.5);
  same(asked(@"reject"), @[@"reject e1 ali KEY"], @"declined without the app");
  same(r.told, @[], @"the app does not hear it");
  [r ring:news(@"e1", 1) done:^(BOOL yes) { rings = yes; }]; spin(0.2);
  check(rings && r.fake.log.count == 1, @"and it does not ring again");

  r = fresh();
  r.fake.refuse = CXErrorCodeIncomingCallErrorFilteredByDoNotDisturb;
  check(push(r, news(@"f1", 1)), @"Do Not Disturb");
  [r ring:news(@"f1", 1) done:^(BOOL yes) { rings = yes; }]; spin(0.3);
  check(!rings, @"the open app rings by itself then");

  r = fresh(); r.fake.silent = YES; rings = YES;
  [r ring:news(@"f2", 1) done:^(BOOL yes) { rings = yes; }]; spin(2);
  check(rings, @"CallKit says nothing: waits a moment"); spin(1.3);
  check(!rings && [r.fake.log.lastObject isEqual:@"end 1"], @"then the app rings");

  r = fresh();
  for (id wrong in @[@"text", @{}, @{@"id": @1}, @{@"id": @"g", @"by": NSNull.null}]) {
    NSUInteger n = r.fake.log.count;
    check(push(r, wrong) && r.fake.log.count == n + 2, @"a push with something wrong shows a call and ends it");
  }
  check(push(r, nil), @"a push without a call too");
  [r setApi:nil texts:nil];
  check(push(r, news(@"h1", 1)) && [r.fake.log.lastObject isEqual:@"ring"], @"first unlock after a restart: nothing can be read, but it rings");
  r = fresh(); [r setApi:nil texts:nil];
  [r ring:news(@"i1", 1) done:^(BOOL yes) { rings = yes; }];
  check(!rings && !r.fake.log.count, @"turned off: the app rings");
  r = fresh(); r.cannot = YES; rings = YES;
  [r ring:news(@"i2", 1) done:^(BOOL yes) { rings = yes; }];
  check(!rings, @"without voip in Info.plist: the app rings");

  printf(failed ? "%d FAILED\n" : "ALL PASSED\n", failed);
} return failed ? 1 : 0; }
