import CoreBluetooth
import Foundation

/// What the recorder stores about the strap, so the samples in Health say where they came from.
struct StrapInfo: Codable, Equatable {
    var identifier: String
    var name: String?
    var manufacturer: String?
    var model: String?
    var firmware: String?
    var hardware: String?
}

/// A Bluetooth heart-rate strap (any device with the standard Heart Rate service — the
/// Polar OH1 included), connected directly by this app: no Polar Flow in between.
///
/// - The chosen strap is remembered; while the monitor is active it reconnects on its own
///   whenever the strap comes back in range. A pending `connect` has no timeout and keeps
///   working in the background, which is what carries a recording through a dropout.
/// - Kept in standby from launch: a pending connection costs nothing until the strap is
///   switched on, and then it connects and the recorder pops up.
/// - Background: `bluetooth-central` mode keeps notifications arriving with the phone locked;
///   state restoration lets iOS relaunch the app for the strap if it was evicted mid-session
///   (not after a swipe-away — iOS treats that as "stop").
@MainActor
final class HeartRateMonitor: NSObject, ObservableObject {
    enum Status: Equatable {
        case inactive
        case unavailable(String)
        case noStrap
        case searching
        case connecting(String)
        case connected(String)
    }

    struct Found: Identifiable, Equatable {
        let id: UUID
        let name: String
        var rssi: Int
    }

    @Published private(set) var status: Status = .inactive
    @Published private(set) var bpm: Int?
    @Published private(set) var contact: Bool?
    @Published private(set) var battery: Int?
    @Published private(set) var found: [Found] = []
    @Published private(set) var strap: StrapInfo?
    @Published private(set) var scanning = false
    /// Time of the last usable reading; the screen greys the number when it goes stale.
    @Published private(set) var lastReading: Date?

    /// Every usable reading, with the time it arrived.
    var onReading: ((Date, Int) -> Void)?
    /// The remembered strap just connected — switched on, or back in range.
    var onConnect: ((String) -> Void)?

    private static let heartRateService = CBUUID(string: "180D")
    private static let measurement = CBUUID(string: "2A37")
    private static let batteryService = CBUUID(string: "180F")
    private static let batteryLevel = CBUUID(string: "2A19")
    private static let deviceInfo = CBUUID(string: "180A")
    private static let manufacturerName = CBUUID(string: "2A29")
    private static let modelNumber = CBUUID(string: "2A24")
    private static let firmwareRevision = CBUUID(string: "2A26")
    private static let hardwareRevision = CBUUID(string: "2A27")
    private static let savedKey = "heartRateStrapID"
    private static let savedNameKey = "heartRateStrapName"
    private static let lastUsedKey = "heartRateStrapLastUsed"
    private static let batteryKey = "heartRateStrapBattery"
    private static let batteryAtKey = "heartRateStrapBatteryAt"
    private static let restoreID = "workout-sync-hr-strap"

    private var central: CBCentralManager?
    private var peripheral: CBPeripheral?
    private var active = false
    private var candidates: [UUID: CBPeripheral] = [:]

    private var savedID: UUID? {
        get { UserDefaults.standard.string(forKey: Self.savedKey).flatMap(UUID.init(uuidString:)) }
        set { UserDefaults.standard.set(newValue?.uuidString, forKey: Self.savedKey) }
    }

    var hasSavedStrap: Bool { savedID != nil }

    /// The strap this phone used before, as the list shows it — also when it is out of range.
    struct Remembered {
        let id: UUID
        let name: String
        let lastUsed: Date?
    }

    var remembered: Remembered? {
        guard let savedID else { return nil }
        let d = UserDefaults.standard
        return Remembered(id: savedID,
                          name: d.string(forKey: Self.savedNameKey) ?? "Heart-rate strap",
                          lastUsed: d.object(forKey: Self.lastUsedKey) as? Date)
    }

    /// The strap's battery as last read, kept after it disconnects — the recorder takes it at
    /// End, by when the strap is often already off.
    struct BatteryReading {
        let level: Int
        let at: Date
    }

    var lastBattery: BatteryReading? {
        let d = UserDefaults.standard
        guard let at = d.object(forKey: Self.batteryAtKey) as? Date,
              let level = d.object(forKey: Self.batteryKey) as? Int else { return nil }
        return BatteryReading(level: level, at: at)
    }

    /// Called when a recording starts on the connected strap.
    func markUsed() {
        UserDefaults.standard.set(Date(), forKey: Self.lastUsedKey)
        objectWillChange.send()
    }

    /// Connects to the remembered strap (the first call shows the Bluetooth permission prompt).
    func activate() {
        active = true
        if central == nil {
            central = CBCentralManager(delegate: self, queue: .main, options: [
                CBCentralManagerOptionRestoreIdentifierKey: Self.restoreID,
                CBCentralManagerOptionShowPowerAlertKey: true,
            ])
        } else {
            reconnect()
        }
    }

    /// Drops the connection so the strap is not kept busy between workouts.
    /// Standby, from launch: a pending connection to the remembered strap, so switching the
    /// strap on connects it (in the background too) and the record screen can come up. Only
    /// when Bluetooth was allowed before, so launch never shows the permission prompt.
    func standby() {
        guard hasSavedStrap, CBCentralManager.authorization == .allowedAlways else { return }
        activate()
    }

    func scan() {
        guard let central, central.state == .poweredOn else { return }
        found = []
        candidates = [:]
        scanning = true
        if peripheral == nil { status = .searching }
        central.scanForPeripherals(withServices: [Self.heartRateService])
        // Also offer a strap another app on the phone is already connected to.
        for p in central.retrieveConnectedPeripherals(withServices: [Self.heartRateService]) {
            remember(p, rssi: 0)
        }
    }

    func stopScan() {
        central?.stopScan()
        scanning = false
    }

    func choose(_ id: UUID) {
        guard let central, let p = candidates[id] else { return }
        stopScan()
        if let old = peripheral, old.identifier != id { central.cancelPeripheralConnection(old) }
        savedID = id
        connect(p)
    }

    func forget() {
        if let peripheral { central?.cancelPeripheralConnection(peripheral) }
        peripheral = nil
        savedID = nil
        UserDefaults.standard.removeObject(forKey: Self.savedNameKey)
        UserDefaults.standard.removeObject(forKey: Self.lastUsedKey)
        UserDefaults.standard.removeObject(forKey: Self.batteryKey)
        UserDefaults.standard.removeObject(forKey: Self.batteryAtKey)
        strap = nil
        bpm = nil
        battery = nil
        status = .noStrap
    }

    // MARK: -

    private func reconnect() {
        guard active, let central else { return }
        switch central.state {
        case .poweredOn: break
        case .unauthorized:
            status = .unavailable("Bluetooth access is off for Workout Sync — Settings → Workout Sync → Bluetooth.")
            return
        case .poweredOff:
            status = .unavailable("Bluetooth is off.")
            return
        case .unsupported:
            status = .unavailable("This device has no Bluetooth LE.")
            return
        default:
            return
        }
        if let peripheral, peripheral.state == .connected {
            peripheral.delegate = self
            status = .connected(displayName(peripheral))
            peripheral.discoverServices([Self.heartRateService, Self.batteryService, Self.deviceInfo])
            return
        }
        guard let savedID else {
            status = .noStrap
            scan()
            return
        }
        let known = peripheral.map { [$0] } ?? central.retrievePeripherals(withIdentifiers: [savedID])
        if let p = known.first(where: { $0.identifier == savedID }) {
            connect(p)
        } else {
            // Not known to this phone any more (Bluetooth reset): find it again.
            status = .searching
            scan()
        }
    }

    private func connect(_ p: CBPeripheral) {
        peripheral = p
        p.delegate = self
        status = .connecting(displayName(p))
        central?.connect(p)
    }

    private func remember(_ p: CBPeripheral, rssi: Int) {
        candidates[p.identifier] = p
        let entry = Found(id: p.identifier, name: displayName(p), rssi: rssi)
        if let i = found.firstIndex(where: { $0.id == p.identifier }) {
            found[i] = entry
        } else {
            found.append(entry)
        }
        // The remembered strap turned up again after a Bluetooth reset: take it.
        if p.identifier == savedID, peripheral == nil || peripheral?.state != .connected {
            stopScan()
            connect(p)
        }
    }

    private func displayName(_ p: CBPeripheral) -> String { p.name ?? "Heart-rate strap" }

    private func handle(_ characteristic: CBCharacteristic, of p: CBPeripheral) {
        guard let data = characteristic.value else { return }
        switch characteristic.uuid {
        case Self.measurement:
            guard let reading = HeartRateMeasurement.parse(data) else { return }
            contact = reading.contact
            guard HeartRateMeasurement.usable(reading) else {
                bpm = nil
                return
            }
            let now = Date()
            bpm = reading.bpm
            lastReading = now
            onReading?(now, reading.bpm)
        case Self.batteryLevel:
            guard let level = data.first.map(Int.init), (0...100).contains(level) else { return }
            battery = level
            UserDefaults.standard.set(level, forKey: Self.batteryKey)
            UserDefaults.standard.set(Date(), forKey: Self.batteryAtKey)
        case Self.manufacturerName:
            strap?.manufacturer = String(decoding: data, as: UTF8.self)
        case Self.modelNumber:
            strap?.model = String(decoding: data, as: UTF8.self)
        case Self.firmwareRevision:
            strap?.firmware = String(decoding: data, as: UTF8.self)
        case Self.hardwareRevision:
            strap?.hardware = String(decoding: data, as: UTF8.self)
        default:
            break
        }
    }
}

extension HeartRateMonitor: CBCentralManagerDelegate {
    nonisolated func centralManagerDidUpdateState(_ central: CBCentralManager) {
        MainActor.assumeIsolated { reconnect() }
    }

    nonisolated func centralManager(_ central: CBCentralManager, willRestoreState dict: [String: Any]) {
        let restored = dict[CBCentralManagerRestoredStatePeripheralsKey] as? [CBPeripheral] ?? []
        MainActor.assumeIsolated {
            // iOS relaunched the app for the strap: carry on with it.
            active = true
            if let p = restored.first(where: { $0.identifier == savedID }) ?? restored.first {
                peripheral = p
                p.delegate = self
            }
        }
    }

    nonisolated func centralManager(_ central: CBCentralManager, didDiscover p: CBPeripheral,
                                    advertisementData: [String: Any], rssi RSSI: NSNumber) {
        MainActor.assumeIsolated { remember(p, rssi: RSSI.intValue) }
    }

    nonisolated func centralManager(_ central: CBCentralManager, didConnect p: CBPeripheral) {
        MainActor.assumeIsolated {
            guard p.identifier == peripheral?.identifier else { return }
            if strap?.identifier != p.identifier.uuidString {
                strap = StrapInfo(identifier: p.identifier.uuidString, name: p.name)
            }
            status = .connected(displayName(p))
            if p.identifier == savedID {
                UserDefaults.standard.set(displayName(p), forKey: Self.savedNameKey)
            }
            p.discoverServices([Self.heartRateService, Self.batteryService, Self.deviceInfo])
            onConnect?(displayName(p))
        }
    }

    nonisolated func centralManager(_ central: CBCentralManager, didFailToConnect p: CBPeripheral, error: Error?) {
        MainActor.assumeIsolated {
            guard active, p.identifier == peripheral?.identifier else { return }
            connect(p)
        }
    }

    nonisolated func centralManager(_ central: CBCentralManager, didDisconnectPeripheral p: CBPeripheral, error: Error?) {
        MainActor.assumeIsolated {
            guard p.identifier == peripheral?.identifier else { return }
            bpm = nil
            contact = nil
            // Out of range, or the strap slipped off and slept: wait for it to come back.
            if active { connect(p) } else { status = .inactive }
        }
    }
}

extension HeartRateMonitor: CBPeripheralDelegate {
    nonisolated func peripheral(_ p: CBPeripheral, didDiscoverServices error: Error?) {
        MainActor.assumeIsolated {
            for service in p.services ?? [] {
                switch service.uuid {
                case Self.heartRateService: p.discoverCharacteristics([Self.measurement], for: service)
                case Self.batteryService: p.discoverCharacteristics([Self.batteryLevel], for: service)
                case Self.deviceInfo:
                    p.discoverCharacteristics([Self.manufacturerName, Self.modelNumber,
                                               Self.firmwareRevision, Self.hardwareRevision], for: service)
                default: break
                }
            }
        }
    }

    nonisolated func peripheral(_ p: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        MainActor.assumeIsolated {
            for c in service.characteristics ?? [] {
                switch c.uuid {
                case Self.measurement:
                    p.setNotifyValue(true, for: c)
                case Self.batteryLevel:
                    p.readValue(for: c)
                    if c.properties.contains(.notify) { p.setNotifyValue(true, for: c) }
                default:
                    p.readValue(for: c)
                }
            }
        }
    }

    nonisolated func peripheral(_ p: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        MainActor.assumeIsolated {
            guard error == nil else { return }
            handle(characteristic, of: p)
        }
    }
}
