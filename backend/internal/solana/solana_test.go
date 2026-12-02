package solana

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/binary"
	"testing"
)

func TestBase58RoundTrip(t *testing.T) {
	pk, err := DecodePubkey(TokenProgramID)
	if err != nil {
		t.Fatalf("DecodePubkey failed: %v", err)
	}
	got := Base58Encode(pk[:])
	if got != TokenProgramID {
		t.Fatalf("Base58 roundtrip mismatch: got %s want %s", got, TokenProgramID)
	}
}

func TestDeriveATAAndBuildFaucetTx(t *testing.T) {
	seed := make([]byte, 32)
	for i := range seed {
		seed[i] = byte(i + 1)
	}
	priv := ed25519.NewKeyFromSeed(seed)
	var mint, recipient, bh [32]byte
	mint[0] = 0xAA
	recipient[0] = 0xBB
	bh[0] = 0xCC

	txB64, ata, err := BuildSignedFaucetTx(priv, mint, recipient, 100_000_000, 20_000_000, bh)
	if err != nil {
		t.Fatalf("BuildSignedFaucetTx failed: %v", err)
	}
	if ata == [32]byte{} {
		t.Fatal("derived ATA is zero")
	}
	raw, err := base64.StdEncoding.DecodeString(txB64)
	if err != nil {
		t.Fatalf("decode tx base64: %v", err)
	}
	// First byte is compact-u16 signature count = 1, followed by 64-byte signature
	if raw[0] != 1 || len(raw) < 100 {
		t.Fatalf("unexpected tx bytes len=%d first=%d", len(raw), raw[0])
	}
	pub := priv.Public().(ed25519.PublicKey)
	if !ed25519.Verify(pub, raw[65:], raw[1:65]) {
		t.Fatal("ed25519 signature verification failed")
	}
}

func TestDecodeMarketAndPosition(t *testing.T) {
	mData := make([]byte, 408)
	disc := AccountDiscriminator("Market")
	copy(mData[:8], disc[:])
	binary.LittleEndian.PutUint64(mData[40:48], 42) // market_id
	// Write mu = 5.0 in I80F48 at offset 8+32+8+32+32+32+8+8+8+16*4 = 232
	binary.LittleEndian.PutUint64(mData[232:240], uint64(5)<<48)
	m, err := DecodeMarketAccount("Market111", mData)
	if err != nil {
		t.Fatalf("DecodeMarketAccount failed: %v", err)
	}
	if m.MarketID != 42 || m.Mu != 5.0 || m.Status != "active" {
		t.Fatalf("unexpected decoded market: %+v", m)
	}

	pData := make([]byte, 178)
	pDisc := AccountDiscriminator("Position")
	copy(pData[:8], pDisc[:])
	binary.LittleEndian.PutUint64(pData[72:80], 7) // index
	pData[80] = 1                                 // trader
	p, err := DecodePositionAccount("Pos111", pData)
	if err != nil {
		t.Fatalf("DecodePositionAccount failed: %v", err)
	}
	if p.Index != 7 || p.Kind != "trader" {
		t.Fatalf("unexpected decoded position: %+v", p)
	}

	prog, _ := DecodePubkey("EYWYpUTzbyA8Ecf1i2LBnpLina8f21Vbfm1bGRSiX62H")
	m3, _ := DecodePubkey("3rgqryHVjztsAgT6QShP7CwuDeGivZt4ZY9aZRzE8UMx")
	pda, err := DerivePositionPDA(prog, m3, 1)
	if err != nil {
		t.Fatalf("DerivePositionPDA failed: %v", err)
	}
	if got := Base58Encode(pda[:]); got != "B2Sj2Fbvs6nxHd7jseGRVWHg3LWvEHEhPFQwtMMoNNSQ" {
		t.Fatalf("Position PDA mismatch: got %s", got)
	}
}
