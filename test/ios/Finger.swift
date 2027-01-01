
// The simulator has no CallKit. This does to our code what CallKit does when the user
// presses a button. The app says which one, with the names of the callers.
final class Finger: NSObject {
  static let shared = Finger()
  private var last = ""

  func start() {
    Timer.scheduledTimer(withTimeInterval: 0.2, repeats: true) { _ in
      let names = UserDefaults.standard.dictionary(forKey: "amarwave-calls")?["names"] as? [String: String]
      let button = names?["finger"] ?? ""
      if button != self.last { self.last = button; self.press(button) }
    }
  }

  private func press(_ button: String) {
    let kind = NSClassFromString("AmarWaveRinging") as! NSObject.Type
    let ringing = kind.value(forKey: "shared") as! NSObject
    if button == "answer" {
      ringing.setValue(NSUUID(), forKey: "_uuid")
      ringing.setValue(["id": "x2", "by": "sara", "user": "ali", "key": "KEY", "video": false, "version": 1, "seconds": 45] as [String: Any], forKey: "_call")
      ringing.setValue(true, forKey: "_answered")
      ringing.perform(NSSelectorFromString("ready"))
    } else if button == "hang up" {
      ringing.perform(NSSelectorFromString("providerDidReset:"), with: nil)
    }
  }
}
