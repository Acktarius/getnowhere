import Foundation

/**
 * SecItemCopyMatching stand-in. Status codes are SecBase.h at Security db15acbe.
 * LAErrorUserCancel (-2) maps to errSecUserCanceled; other LA errors map to errSecAuthFailed.
 * A non-success return leaves the result unset (SecItem.m SecOSStatusWith / SecItemCopyMatching).
 */
public typealias CFDictionary = [String: Any]
public typealias CFTypeRef = AnyObject
public class CFError {}
public class CFAllocator {}

public struct SecAccessControlCreateFlags: OptionSet {
  public let rawValue: UInt
  public init(rawValue: UInt) { self.rawValue = rawValue }
  public static let biometryCurrentSet = SecAccessControlCreateFlags(rawValue: 1 << 1)
}

public final class SecAccessControl {}

public typealias OSStatus = Int32
public let errSecSuccess: OSStatus = 0
public let errSecUserCanceled: OSStatus = -128
public let errSecAuthFailed: OSStatus = -25293
public let errSecItemNotFound: OSStatus = -25300

public let kSecClass = "kSecClass"
public let kSecClassGenericPassword = "kSecClassGenericPassword"
public let kSecAttrService = "kSecAttrService"
public let kSecAttrAccount = "kSecAttrAccount"
public let kSecAttrAccessControl = "kSecAttrAccessControl"
public let kSecAttrAccessible = "kSecAttrAccessible"
public let kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly =
  "kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly"
public let kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly =
  "kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly"
public let kSecValueData = "kSecValueData"
public let kSecReturnData = "kSecReturnData"
public let kSecMatchLimit = "kSecMatchLimit"
public let kSecMatchLimitOne = "kSecMatchLimitOne"
public let kSecUseAuthenticationContext = "kSecUseAuthenticationContext"

private struct StoredItem {
  var service: String
  var account: String
  var data: Data
  var biometric: Bool
}

private var stored: [StoredItem] = []
private var authMode = "userCancel"
private var enrolledAccount = ""
private var biometricCopyCount = 0
private var biometricAccounts: [String] = []
private var accountsReturningSecret: [String] = []
private var authorizingReadSucceeded = false

public func gnhTestResetKeychain() {
  stored = []
  authMode = "userCancel"
  enrolledAccount = ""
  biometricCopyCount = 0
  biometricAccounts = []
  accountsReturningSecret = []
  authorizingReadSucceeded = false
}

public func gnhTestSetEnrolledAccount(_ account: String) {
  enrolledAccount = account
}

public func gnhTestSetAuthMode(_ mode: String) {
  authMode = mode
}

public func gnhTestSeed(service: String, account: String, value: String, biometric: Bool) {
  stored.append(
    StoredItem(service: service, account: account, data: Data(value.utf8), biometric: biometric),
  )
}

public func gnhTestBiometricCopyCount() -> Int { biometricCopyCount }
public func gnhTestBiometricAccounts() -> [String] { biometricAccounts }
public func gnhTestAccountsReturningSecret() -> [String] { accountsReturningSecret }
public func gnhTestAuthorizingReadSucceeded() -> Bool { authorizingReadSucceeded }

public func SecAccessControlCreateWithFlags(
  _ allocator: CFAllocator?,
  _ protection: Any,
  _ flags: SecAccessControlCreateFlags,
  _ error: UnsafeMutablePointer<Unmanaged<CFError>?>?,
) -> SecAccessControl? {
  _ = allocator
  _ = protection
  _ = flags
  error?.pointee = nil
  return SecAccessControl()
}

private func stringValue(_ query: CFDictionary, _ key: String) -> String? {
  query[key] as? String
}

public func SecItemCopyMatching(
  _ query: CFDictionary,
  _ result: UnsafeMutablePointer<CFTypeRef?>?,
) -> OSStatus {
  let service = stringValue(query, kSecAttrService) ?? ""
  let account = stringValue(query, kSecAttrAccount) ?? ""
  guard let item = stored.first(where: { $0.service == service && $0.account == account }) else {
    return errSecItemNotFound
  }
  if item.biometric {
    biometricCopyCount += 1
    biometricAccounts.append(account)
    let firstRead = biometricCopyCount == 1
    // A later copy is a different lookup. It must not authorize the cancelled read.
    if !firstRead {
      result?.pointee = Data("later-lookup".utf8) as NSData
      accountsReturningSecret.append(account)
      return errSecSuccess
    }
    if authMode == "success" && account == enrolledAccount {
      result?.pointee = item.data as NSData
      accountsReturningSecret.append(account)
      authorizingReadSucceeded = true
      return errSecSuccess
    }
    if authMode == "successNil" {
      result?.pointee = nil
      return errSecSuccess
    }
    result?.pointee = nil
    if authMode == "authFailed" { return errSecAuthFailed }
    return errSecUserCanceled
  }
  result?.pointee = item.data as NSData
  return errSecSuccess
}

public func SecItemAdd(
  _ attributes: CFDictionary,
  _ result: UnsafeMutablePointer<CFTypeRef?>?,
) -> OSStatus {
  _ = result
  let service = stringValue(attributes, kSecAttrService) ?? ""
  let account = stringValue(attributes, kSecAttrAccount) ?? ""
  let data = attributes[kSecValueData] as? Data ?? Data()
  stored.removeAll { $0.service == service && $0.account == account }
  stored.append(
    StoredItem(
      service: service,
      account: account,
      data: data,
      biometric: attributes[kSecAttrAccessControl] != nil,
    ),
  )
  return errSecSuccess
}

public func SecItemUpdate(_ query: CFDictionary, _ attributes: CFDictionary) -> OSStatus {
  let service = stringValue(query, kSecAttrService) ?? ""
  let account = stringValue(query, kSecAttrAccount) ?? ""
  guard let index = stored.firstIndex(where: { $0.service == service && $0.account == account })
  else { return errSecItemNotFound }
  if let data = attributes[kSecValueData] as? Data {
    stored[index].data = data
  }
  return errSecSuccess
}

public func SecItemDelete(_ query: CFDictionary) -> OSStatus {
  let service = stringValue(query, kSecAttrService) ?? ""
  let account = stringValue(query, kSecAttrAccount) ?? ""
  let before = stored.count
  stored.removeAll { $0.service == service && $0.account == account }
  return stored.count == before ? errSecItemNotFound : errSecSuccess
}
