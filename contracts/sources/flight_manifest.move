/// flight_manifest.move
/// Tracks expected vs actual baggage counts per flight.
/// Loader oracle registers expected count at load start.
/// Ramp oracle confirms each bag loaded and unloaded.
/// Mismatch between loaded and unloaded auto-triggers anomaly.
module baggagechain::flight_manifest {
    use sui::object::{Self, UID, ID};
    use sui::tx_context::{Self, TxContext};
    use sui::transfer;
    use sui::table::{Self, Table};
    use sui::event;
    use std::string::{Self, String};

    // ── Error codes ───────────────────────────────────────────────────────────
    const E_MANIFEST_EXISTS: u64          = 0x300;
    const E_MANIFEST_NOT_FOUND: u64       = 0x301;
    const E_MANIFEST_FINALIZED: u64       = 0x302;
    const E_NOT_AUTHORIZED: u64           = 0x303;
    const E_LOAD_NOT_STARTED: u64         = 0x304;
    const E_LOAD_ALREADY_STARTED: u64     = 0x305;

    // ── Manifest status constants ─────────────────────────────────────────────
    const STATUS_PENDING:   u8 = 0;
    const STATUS_LOADING:   u8 = 1;
    const STATUS_IN_FLIGHT: u8 = 2;
    const STATUS_UNLOADING: u8 = 3;
    const STATUS_COMPLETE:  u8 = 4;
    const STATUS_MISMATCH:  u8 = 5;

    // ── Structs ───────────────────────────────────────────────────────────────

    public struct FlightManifest has key, store {
        id: UID,
        flight_id: u64,
        origin_airport: String,
        dest_airport: String,
        expected_count: u64,
        loaded_count: u64,
        unloaded_count: u64,
        status: u8,
        created_at: u64,
        finalized_at: u64,
        loader_oracle: address,
        /// IDs of all BaggageObjects confirmed loaded
        loaded_bags: vector<ID>,
        /// IDs of all BaggageObjects confirmed unloaded
        unloaded_bags: vector<ID>,
    }

    /// Shared registry: flight_id (as bytes) → FlightManifest object ID
    public struct ManifestRegistry has key {
        id: UID,
        manifests: Table<u64, ID>,
        total_flights: u64,
        total_mismatches: u64,
    }

    // ── Events ────────────────────────────────────────────────────────────────

    public struct ManifestCreated has copy, drop {
        manifest_id: ID,
        flight_id: u64,
        expected_count: u64,
        origin_airport: String,
        dest_airport: String,
        timestamp: u64,
    }

    public struct BagLoadConfirmed has copy, drop {
        manifest_id: ID,
        bag_id: ID,
        flight_id: u64,
        loaded_count: u64,
        expected_count: u64,
        timestamp: u64,
    }

    public struct BagUnloadConfirmed has copy, drop {
        manifest_id: ID,
        bag_id: ID,
        flight_id: u64,
        unloaded_count: u64,
        timestamp: u64,
    }

    public struct ManifestFinalized has copy, drop {
        manifest_id: ID,
        flight_id: u64,
        expected_count: u64,
        loaded_count: u64,
        unloaded_count: u64,
        has_mismatch: bool,
        timestamp: u64,
    }

    public struct ManifestMismatchDetected has copy, drop {
        manifest_id: ID,
        flight_id: u64,
        expected_count: u64,
        actual_count: u64,
        missing_count: u64,
        timestamp: u64,
    }

    // ── Module init ───────────────────────────────────────────────────────────

    fun init(ctx: &mut TxContext) {
        transfer::share_object(ManifestRegistry {
            id: object::new(ctx),
            manifests: table::new(ctx),
            total_flights: 0,
            total_mismatches: 0,
        });
    }

    // ── Entry: Create manifest (loader oracle, pre-flight) ────────────────────

    public entry fun create_manifest(
        registry: &mut ManifestRegistry,
        flight_id: u64,
        expected_count: u64,
        origin_airport: vector<u8>,
        dest_airport: vector<u8>,
        cap: &baggagechain::access_control::DeviceCap,
        ctx: &mut TxContext,
    ) {
        baggagechain::access_control::assert_authorized_type(
            cap,
            baggagechain::access_control::device_type_loader(),
        );

        assert!(
            !table::contains(&registry.manifests, flight_id),
            E_MANIFEST_EXISTS,
        );

        let now = tx_context::epoch(ctx);
        let uid = object::new(ctx);
        let manifest_id = object::uid_to_inner(&uid);

        let manifest = FlightManifest {
            id:              uid,
            flight_id,
            origin_airport:  string::utf8(origin_airport),
            dest_airport:    string::utf8(dest_airport),
            expected_count,
            loaded_count:    0,
            unloaded_count:  0,
            status:          STATUS_LOADING,
            created_at:      now,
            finalized_at:    0,
            loader_oracle:   tx_context::sender(ctx),
            loaded_bags:     vector::empty(),
            unloaded_bags:   vector::empty(),
        };

        table::add(&mut registry.manifests, flight_id, manifest_id);
        registry.total_flights = registry.total_flights + 1;

        event::emit(ManifestCreated {
            manifest_id,
            flight_id,
            expected_count,
            origin_airport: manifest.origin_airport,
            dest_airport:   manifest.dest_airport,
            timestamp:      now,
        });

        transfer::share_object(manifest);
    }

    // ── Entry: Confirm bag loaded ─────────────────────────────────────────────

    public entry fun confirm_bag_loaded(
        manifest: &mut FlightManifest,
        bag_id: address,
        cap: &baggagechain::access_control::DeviceCap,
        ctx: &mut TxContext,
    ) {
        baggagechain::access_control::assert_authorized_type(
            cap,
            baggagechain::access_control::device_type_loader(),
        );
        assert!(manifest.status == STATUS_LOADING, E_LOAD_NOT_STARTED);

        let bag_object_id = object::id_from_address(bag_id);
        vector::push_back(&mut manifest.loaded_bags, bag_object_id);
        manifest.loaded_count = manifest.loaded_count + 1;

        let now = tx_context::epoch(ctx);
        event::emit(BagLoadConfirmed {
            manifest_id:    object::uid_to_inner(&manifest.id),
            bag_id:         bag_object_id,
            flight_id:      manifest.flight_id,
            loaded_count:   manifest.loaded_count,
            expected_count: manifest.expected_count,
            timestamp:      now,
        });
    }

    // ── Entry: Set manifest in-flight (no more loads) ─────────────────────────

    public entry fun set_in_flight(
        manifest: &mut FlightManifest,
        cap: &baggagechain::access_control::DeviceCap,
        _ctx: &mut TxContext,
    ) {
        baggagechain::access_control::assert_authorized_type(
            cap,
            baggagechain::access_control::device_type_loader(),
        );
        assert!(manifest.status == STATUS_LOADING, E_LOAD_NOT_STARTED);
        manifest.status = STATUS_IN_FLIGHT;
    }

    // ── Entry: Confirm bag unloaded ───────────────────────────────────────────

    public entry fun confirm_bag_unloaded(
        manifest: &mut FlightManifest,
        bag_id: address,
        cap: &baggagechain::access_control::DeviceCap,
        ctx: &mut TxContext,
    ) {
        baggagechain::access_control::assert_authorized_type(
            cap,
            baggagechain::access_control::device_type_ramp(),
        );

        // Allow unloading from IN_FLIGHT or UNLOADING status
        assert!(
            manifest.status == STATUS_IN_FLIGHT ||
            manifest.status == STATUS_UNLOADING,
            E_LOAD_NOT_STARTED,
        );

        if (manifest.status == STATUS_IN_FLIGHT) {
            manifest.status = STATUS_UNLOADING;
        };

        let bag_object_id = object::id_from_address(bag_id);
        vector::push_back(&mut manifest.unloaded_bags, bag_object_id);
        manifest.unloaded_count = manifest.unloaded_count + 1;

        let now = tx_context::epoch(ctx);
        event::emit(BagUnloadConfirmed {
            manifest_id:    object::uid_to_inner(&manifest.id),
            bag_id:         bag_object_id,
            flight_id:      manifest.flight_id,
            unloaded_count: manifest.unloaded_count,
            timestamp:      now,
        });
    }

    // ── Entry: Finalize manifest (auto-detects mismatch) ─────────────────────

    public entry fun finalize_manifest(
        registry: &mut ManifestRegistry,
        manifest: &mut FlightManifest,
        cap: &baggagechain::access_control::DeviceCap,
        ctx: &mut TxContext,
    ) {
        baggagechain::access_control::assert_authorized_type(
            cap,
            baggagechain::access_control::device_type_ramp(),
        );
        assert!(manifest.status != STATUS_COMPLETE, E_MANIFEST_FINALIZED);
        assert!(manifest.status != STATUS_PENDING, E_LOAD_NOT_STARTED);

        let now = tx_context::epoch(ctx);
        let has_mismatch = manifest.loaded_count != manifest.unloaded_count
            || manifest.loaded_count != manifest.expected_count;

        if (has_mismatch) {
            manifest.status = STATUS_MISMATCH;
            registry.total_mismatches = registry.total_mismatches + 1;

            let missing = if (manifest.loaded_count > manifest.unloaded_count) {
                manifest.loaded_count - manifest.unloaded_count
            } else { 0 };

            event::emit(ManifestMismatchDetected {
                manifest_id:    object::uid_to_inner(&manifest.id),
                flight_id:      manifest.flight_id,
                expected_count: manifest.expected_count,
                actual_count:   manifest.unloaded_count,
                missing_count:  missing,
                timestamp:      now,
            });
        } else {
            manifest.status = STATUS_COMPLETE;
        };

        manifest.finalized_at = now;

        event::emit(ManifestFinalized {
            manifest_id:    object::uid_to_inner(&manifest.id),
            flight_id:      manifest.flight_id,
            expected_count: manifest.expected_count,
            loaded_count:   manifest.loaded_count,
            unloaded_count: manifest.unloaded_count,
            has_mismatch,
            timestamp:      now,
        });
    }

    // ── Read-only accessors ───────────────────────────────────────────────────

    public fun flight_id(m: &FlightManifest): u64          { m.flight_id }
    public fun expected_count(m: &FlightManifest): u64     { m.expected_count }
    public fun loaded_count(m: &FlightManifest): u64       { m.loaded_count }
    public fun unloaded_count(m: &FlightManifest): u64     { m.unloaded_count }
    public fun status(m: &FlightManifest): u8              { m.status }
    public fun has_mismatch(m: &FlightManifest): bool      { m.status == STATUS_MISMATCH }

    public fun status_pending(): u8   { STATUS_PENDING }
    public fun status_loading(): u8   { STATUS_LOADING }
    public fun status_in_flight(): u8 { STATUS_IN_FLIGHT }
    public fun status_unloading(): u8 { STATUS_UNLOADING }
    public fun status_complete(): u8  { STATUS_COMPLETE }
    public fun status_mismatch(): u8  { STATUS_MISMATCH }

    public fun registry_total(r: &ManifestRegistry): u64      { r.total_flights }
    public fun registry_mismatches(r: &ManifestRegistry): u64 { r.total_mismatches }

    #[test_only]
    public fun init_for_testing(ctx: &mut TxContext) { init(ctx); }
}
