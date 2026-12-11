module suiprocure::foundation {
    // M0 compilation probe. No escrow, organization authority, or settlement
    // entry points exist yet; later milestones implement the audited policy.
    public fun protocol_version(): u64 {
        1
    }

    #[test]
    fun test_protocol_version() {
        assert!(protocol_version() == 1, 0);
    }
}
