#!/bin/sh
# Keep block CBOR available to verify the original transaction bodies during co-signing.
export STORE_BLOCKS_SAVECBOR=true
export STORE_CARDANO_RETURNBLOCKCBOR=true
exec yaci-devkit up --enable-yaci-store
