import Foundation
import Security

/** JSON shape matches GnhSecurityModule.jsonString. */
func jsonString(_ object: Any) -> String {
  guard JSONSerialization.isValidJSONObject(object),
    let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]),
    let text = String(data: data, encoding: .utf8)
  else { return "{\"error\":\"failed\"}" }
  return text
}

@main
enum Driver {
  static func main() {
    run()
  }
}

func run() {
let mode = CommandLine.arguments.dropFirst().first ?? "userCancel"
let prefsService = "im.getnowhere.app.gnh.secureprefs"
let biometricService = "im.getnowhere.app.gnh.biometric"
let enrolledAccount = "app-credential-id"

gnhTestResetKeychain()
gnhTestSetEnrolledAccount(enrolledAccount)
gnhTestSetAuthMode(mode == "missingCredential" ? "userCancel" : mode)
if mode != "missingCredential" {
  gnhTestSeed(
    service: prefsService,
    account: "gnh.appAccessCredentialId",
    value: enrolledAccount,
    biometric: false,
  )
  gnhTestSeed(
    service: biometricService,
    account: enrolledAccount,
    value: "enrolled-item-present",
    biometric: true,
  )
  gnhTestSeed(
    service: biometricService,
    account: "other-credential",
    value: "decoy-item",
    biometric: true,
  )
}

let module = GnhBiometricModule()
let sem = DispatchSemaphore(value: 0)
var completion: [String: Any] = ["error": "missing-completion"]
module.unlockAppAccess { result in
  completion = result
  sem.signal()
}
if sem.wait(timeout: .now() + 2) == .timedOut {
  fputs("unlockAppAccess timed out\n", stderr)
  exit(2)
}

let report: [String: Any] = [
  "resultJson": jsonString(completion),
  "biometricCopyCount": gnhTestBiometricCopyCount(),
  "biometricAccounts": gnhTestBiometricAccounts(),
  "accountsReturningSecret": gnhTestAccountsReturningSecret(),
  "authorizingReadSucceeded": gnhTestAuthorizingReadSucceeded(),
]
print(jsonString(report))
}
