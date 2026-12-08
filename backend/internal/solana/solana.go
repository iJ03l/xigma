package solana

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"strings"
	"sync"

	"filippo.io/edwards25519"
)

const (
	SystemProgramID = "11111111111111111111111111111111"
	TokenProgramID  = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
	AssocTokenID    = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
	I80F48Scale     = float64(int64(1) << 48)
)

const b58Alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"

var b58Index = func() [256]int8 {
	var t [256]int8
	for i := range t {
		t[i] = -1
	}
	for i, c := range b58Alphabet {
		t[c] = int8(i)
	}
	return t
}()

func Base58Encode(input []byte) string {
	if len(input) == 0 {
		return ""
	}
	zeros := 0
	for zeros < len(input) && input[zeros] == 0 {
		zeros++
	}
	buf := make([]byte, len(input)*138/100+1)
	length := 0
	for _, b := range input {
		carry := int(b)
		i := 0
		for it := len(buf) - 1; (carry != 0 || i < length) && it >= 0; it-- {
			carry += 256 * int(buf[it])
			buf[it] = byte(carry % 58)
			carry /= 58
			i++
		}
		length = i
	}
	start := len(buf) - length
	for start < len(buf) && buf[start] == 0 {
		start++
	}
	var out strings.Builder
	out.Grow(zeros + (len(buf) - start))
	for i := 0; i < zeros; i++ {
		out.WriteByte('1')
	}
	for i := start; i < len(buf); i++ {
		out.WriteByte(b58Alphabet[buf[i]])
	}
	return out.String()
}

func Base58Decode(s string) ([]byte, error) {
	if s == "" {
		return nil, errors.New("empty base58 string")
	}
	zeros := 0
	for zeros < len(s) && s[zeros] == '1' {
		zeros++
	}
	buf := make([]byte, len(s)*733/1000+1)
	length := 0
	for i := zeros; i < len(s); i++ {
		ch := s[i]
		val := int(b58Index[ch])
		if val == -1 {
			return nil, fmt.Errorf("invalid base58 char: %c", ch)
		}
		carry := val
		j := 0
		for it := len(buf) - 1; (carry != 0 || j < length) && it >= 0; it-- {
			carry += 58 * int(buf[it])
			buf[it] = byte(carry % 256)
			carry /= 256
			j++
		}
		length = j
	}
	start := len(buf) - length
	for start < len(buf) && buf[start] == 0 {
		start++
	}
	out := make([]byte, zeros+(len(buf)-start))
	copy(out[zeros:], buf[start:])
	return out, nil
}

func DecodePubkey(s string) ([32]byte, error) {
	var pk [32]byte
	b, err := Base58Decode(s)
	if err != nil {
		return pk, err
	}
	if len(b) != 32 {
		return pk, fmt.Errorf("expected 32-byte pubkey, got %d", len(b))
	}
	copy(pk[:], b)
	return pk, nil
}

func FindProgramAddress(seeds [][]byte, programID [32]byte) ([32]byte, uint8, error) {
	var pda [32]byte
	for bump := 255; bump >= 0; bump-- {
		h := sha256.New()
		for _, s := range seeds {
			h.Write(s)
		}
		h.Write([]byte{byte(bump)})
		h.Write(programID[:])
		h.Write([]byte("ProgramDerivedAddress"))
		candidate := h.Sum(nil)
		// Off-curve check: if SetBytes fails, it is NOT on Ed25519 curve => valid PDA
		if _, err := new(edwards25519.Point).SetBytes(candidate); err != nil {
			copy(pda[:], candidate)
			return pda, uint8(bump), nil
		}
	}
	return pda, 0, errors.New("unable to find viable PDA")
}

func DeriveAssociatedTokenAddress(owner, mint [32]byte) ([32]byte, error) {
	tokenProg, _ := DecodePubkey(TokenProgramID)
	assocProg, _ := DecodePubkey(AssocTokenID)
	pda, _, err := FindProgramAddress([][]byte{owner[:], tokenProg[:], mint[:]}, assocProg)
	return pda, err
}

func DeriveMarketPDA(programID, authority [32]byte, marketID uint64) ([32]byte, error) {
	var idBytes [8]byte
	binary.LittleEndian.PutUint64(idBytes[:], marketID)
	pda, _, err := FindProgramAddress([][]byte{[]byte("market"), authority[:], idBytes[:]}, programID)
	return pda, err
}

func DerivePositionPDA(programID, market [32]byte, index uint64) ([32]byte, error) {
	var idxBytes [8]byte
	binary.LittleEndian.PutUint64(idxBytes[:], index)
	pda, _, err := FindProgramAddress([][]byte{[]byte("position"), market[:], idxBytes[:]}, programID)
	return pda, err
}

// AccountDiscriminator computes Anchor's 8-byte account discriminator: sha256("account:<Name>")[0..8]
func AccountDiscriminator(name string) [8]byte {
	sum := sha256.Sum256([]byte("account:" + name))
	var out [8]byte
	copy(out[:], sum[:8])
	return out
}

func readI128ToFloat64(b []byte) float64 {
	lo := binary.LittleEndian.Uint64(b[0:8])
	hi := int64(binary.LittleEndian.Uint64(b[8:16]))
	return float64(hi)*math.Ldexp(1.0, 64-48) + float64(lo)*math.Ldexp(1.0, -48)
}

type MarketAccount struct {
	Pubkey                string  `json:"pubkey"`
	Authority             string  `json:"authority"`
	MarketID              uint64  `json:"marketId"`
	UsdcMint              string  `json:"usdcMint"`
	Vault                 string  `json:"vault"`
	PythFeedID            string  `json:"pythFeedId"`
	T0                    int64   `json:"t0"`
	Expiry                int64   `json:"expiry"`
	ResolvedAt            int64   `json:"resolvedAt"`
	K0                    float64 `json:"k0"`
	B0                    float64 `json:"b0"`
	K                     float64 `json:"k"`
	B                     float64 `json:"b"`
	Mu                    float64 `json:"mu"`
	Sigma                 float64 `json:"sigma"`
	Gamma                 float64 `json:"gamma"`
	FeeRate               float64 `json:"feeRate"`
	Status                string  `json:"status"`
	FinalX                float64 `json:"finalX"`
	FinalPriceE6          uint64  `json:"finalPriceE6"`
	TradeCount            uint64  `json:"tradeCount"`
	ClaimedCount          uint64  `json:"claimedCount"`
	Paused                bool    `json:"paused"`
	AdminResolved         bool    `json:"adminResolved"`
	MaxPositionCollateral uint64  `json:"maxPositionCollateral"`
	MaxMarketVault        uint64  `json:"maxMarketVault"`
	ReleasedCash          uint64  `json:"releasedCash"`
	WithdrawnReleased     uint64  `json:"withdrawnReleased"`
	TotalCollateral       uint64  `json:"totalCollateral"`
	AccruedFees           uint64  `json:"accruedFees"`
	LpResidualClaimed     bool    `json:"lpResidualClaimed"`
	ScaleMode             string  `json:"scaleMode"`
	Category              string  `json:"category"`
}

type PositionAccount struct {
	Pubkey     string  `json:"pubkey"`
	Market     string  `json:"market"`
	Owner      string  `json:"owner"`
	Index      uint64  `json:"index"`
	Kind       string  `json:"kind"`
	FromMu     float64 `json:"fromMu"`
	FromSigma  float64 `json:"fromSigma"`
	ToMu       float64 `json:"toMu"`
	ToSigma    float64 `json:"toSigma"`
	K          float64 `json:"k"`
	Collateral uint64  `json:"collateral"`
	FeePaid    uint64  `json:"feePaid"`
	Claimed    bool    `json:"claimed"`
}

func DecodeMarketAccount(pubkey string, data []byte) (*MarketAccount, error) {
	if len(data) < 408 {
		return nil, fmt.Errorf("market account too short: %d", len(data))
	}
	disc := AccountDiscriminator("Market")
	if !bytes.Equal(data[:8], disc[:]) {
		return nil, errors.New("invalid Market discriminator")
	}
	o := 8
	m := &MarketAccount{Pubkey: pubkey}
	m.Authority = Base58Encode(data[o : o+32]); o += 32
	m.MarketID = binary.LittleEndian.Uint64(data[o : o+8]); o += 8
	m.UsdcMint = Base58Encode(data[o : o+32]); o += 32
	m.Vault = Base58Encode(data[o : o+32]); o += 32
	m.PythFeedID = fmt.Sprintf("%x", data[o:o+32]); o += 32
	m.T0 = int64(binary.LittleEndian.Uint64(data[o : o+8])); o += 8
	m.Expiry = int64(binary.LittleEndian.Uint64(data[o : o+8])); o += 8
	m.ResolvedAt = int64(binary.LittleEndian.Uint64(data[o : o+8])); o += 8
	m.K0 = readI128ToFloat64(data[o : o+16]); o += 16
	m.B0 = readI128ToFloat64(data[o : o+16]); o += 16
	m.K = readI128ToFloat64(data[o : o+16]); o += 16
	m.B = readI128ToFloat64(data[o : o+16]); o += 16
	m.Mu = readI128ToFloat64(data[o : o+16]); o += 16
	m.Sigma = readI128ToFloat64(data[o : o+16]); o += 16
	m.Gamma = readI128ToFloat64(data[o : o+16]); o += 16
	m.FeeRate = readI128ToFloat64(data[o : o+16]); o += 16
	if data[o] == 0 {
		m.Status = "active"
	} else {
		m.Status = "resolved"
	}
	o++
	m.FinalX = readI128ToFloat64(data[o : o+16]); o += 16
	m.FinalPriceE6 = binary.LittleEndian.Uint64(data[o : o+8]); o += 8
	m.TradeCount = binary.LittleEndian.Uint64(data[o : o+8]); o += 8
	m.ClaimedCount = binary.LittleEndian.Uint64(data[o : o+8]); o += 8
	m.Paused = data[o] != 0; o++
	m.AdminResolved = data[o] != 0; o++
	m.MaxPositionCollateral = binary.LittleEndian.Uint64(data[o : o+8]); o += 8
	m.MaxMarketVault = binary.LittleEndian.Uint64(data[o : o+8]); o += 8
	o += 16 // skip crystallized_liability
	m.ReleasedCash = binary.LittleEndian.Uint64(data[o : o+8]); o += 8
	m.WithdrawnReleased = binary.LittleEndian.Uint64(data[o : o+8]); o += 8
	m.TotalCollateral = binary.LittleEndian.Uint64(data[o : o+8]); o += 8
	m.AccruedFees = binary.LittleEndian.Uint64(data[o : o+8]); o += 8
	m.LpResidualClaimed = data[o] != 0; o++
	if data[o] == 0 {
		m.ScaleMode = "log"
	} else {
		m.ScaleMode = "linear"
	}
	o++
	switch data[o] {
	case 0:
		m.Category = "crypto"
	case 1:
		m.Category = "political"
	case 2:
		m.Category = "macro"
	default:
		m.Category = "other"
	}
	return m, nil
}

func DecodePositionAccount(pubkey string, data []byte) (*PositionAccount, error) {
	if len(data) < 178 {
		return nil, fmt.Errorf("position account too short: %d", len(data))
	}
	disc := AccountDiscriminator("Position")
	if !bytes.Equal(data[:8], disc[:]) {
		return nil, errors.New("invalid Position discriminator")
	}
	o := 8
	p := &PositionAccount{Pubkey: pubkey}
	p.Market = Base58Encode(data[o : o+32]); o += 32
	p.Owner = Base58Encode(data[o : o+32]); o += 32
	p.Index = binary.LittleEndian.Uint64(data[o : o+8]); o += 8
	if data[o] == 0 {
		p.Kind = "lp"
	} else {
		p.Kind = "trader"
	}
	o++
	p.FromMu = readI128ToFloat64(data[o : o+16]); o += 16
	p.FromSigma = readI128ToFloat64(data[o : o+16]); o += 16
	p.ToMu = readI128ToFloat64(data[o : o+16]); o += 16
	p.ToSigma = readI128ToFloat64(data[o : o+16]); o += 16
	p.K = readI128ToFloat64(data[o : o+16]); o += 16
	p.Collateral = binary.LittleEndian.Uint64(data[o : o+8]); o += 8
	p.FeePaid = binary.LittleEndian.Uint64(data[o : o+8]); o += 8
	p.Claimed = data[o] != 0
	return p, nil
}

// ============================================================================
// Solana Legacy Transaction Builder & Signer (ATA CreateIdempotent + SPL MintTo)
// ============================================================================

type AccountMeta struct {
	Pubkey     [32]byte
	IsSigner   bool
	IsWritable bool
}

type Instruction struct {
	ProgramID [32]byte
	Accounts  []AccountMeta
	Data      []byte
}

func appendCompactU16(buf *bytes.Buffer, v int) {
	for {
		elem := byte(v & 0x7f)
		v >>= 7
		if v == 0 {
			buf.WriteByte(elem)
			break
		}
		buf.WriteByte(elem | 0x80)
	}
}

// BuildSignedFaucetTx builds & signs a Solana transaction that:
// 1. (Optional, if lamports > 0) Transfers devnet SOL for gas & rent to recipient
// 2. Creates the recipient's Associated Token Account idempotently (payer = faucetAuthority)
// 3. Mints `amount` mock-USDC (6 decimals) to that ATA (mintAuthority = faucetAuthority)
func BuildSignedFaucetTx(
	faucetKey ed25519.PrivateKey,
	mint [32]byte,
	recipient [32]byte,
	amount uint64,
	lamports uint64,
	recentBlockhash [32]byte,
) (string, [32]byte, error) {
	if len(faucetKey) != ed25519.PrivateKeySize {
		return "", [32]byte{}, errors.New("invalid ed25519 private key length")
	}
	var payer [32]byte
	copy(payer[:], faucetKey.Public().(ed25519.PublicKey))

	ata, err := DeriveAssociatedTokenAddress(recipient, mint)
	if err != nil {
		return "", [32]byte{}, err
	}

	sysProg, _ := DecodePubkey(SystemProgramID)
	tokProg, _ := DecodePubkey(TokenProgramID)
	ataProg, _ := DecodePubkey(AssocTokenID)

	ixs := make([]Instruction, 0, 3)

	if lamports > 0 {
		// SystemProgram::Transfer = instruction index 2 (u32 LE) + lamports (u64 LE)
		sysData := make([]byte, 12)
		binary.LittleEndian.PutUint32(sysData[0:4], 2)
		binary.LittleEndian.PutUint64(sysData[4:12], lamports)
		ixs = append(ixs, Instruction{
			ProgramID: sysProg,
			Accounts: []AccountMeta{
				{Pubkey: payer, IsSigner: true, IsWritable: true},
				{Pubkey: recipient, IsSigner: false, IsWritable: true},
			},
			Data: sysData,
		})
	}

	// CreateAssociatedTokenAccountIdempotent (discriminator = 1)
	ixCreateATA := Instruction{
		ProgramID: ataProg,
		Accounts: []AccountMeta{
			{Pubkey: payer, IsSigner: true, IsWritable: true},
			{Pubkey: ata, IsSigner: false, IsWritable: true},
			{Pubkey: recipient, IsSigner: false, IsWritable: false},
			{Pubkey: mint, IsSigner: false, IsWritable: false},
			{Pubkey: sysProg, IsSigner: false, IsWritable: false},
			{Pubkey: tokProg, IsSigner: false, IsWritable: false},
		},
		Data: []byte{1},
	}

	// SPL Token MintTo (instruction tag = 7, amount u64 LE)
	mintData := make([]byte, 9)
	mintData[0] = 7
	binary.LittleEndian.PutUint64(mintData[1:], amount)
	ixMintTo := Instruction{
		ProgramID: tokProg,
		Accounts: []AccountMeta{
			{Pubkey: mint, IsSigner: false, IsWritable: true},
			{Pubkey: ata, IsSigner: false, IsWritable: true},
			{Pubkey: payer, IsSigner: true, IsWritable: false},
		},
		Data: mintData,
	}

	ixs = append(ixs, ixCreateATA, ixMintTo)

	// Compile legacy message with canonical account ordering:
	// [signer+writable, signer+readonly, nonsigner+writable, nonsigner+readonly]
	type accState struct {
		pk       [32]byte
		signer   bool
		writable bool
	}
	accMap := map[[32]byte]*accState{}
	var order [][32]byte
	addAcc := func(pk [32]byte, signer, writable bool) {
		if cur, ok := accMap[pk]; ok {
			cur.signer = cur.signer || signer
			cur.writable = cur.writable || writable
			return
		}
		accMap[pk] = &accState{pk: pk, signer: signer, writable: writable}
		order = append(order, pk)
	}

	addAcc(payer, true, true)
	for _, ix := range ixs {
		for _, m := range ix.Accounts {
			addAcc(m.Pubkey, m.IsSigner, m.IsWritable)
		}
		addAcc(ix.ProgramID, false, false)
	}

	var sigW, sigRO, nsW, nsRO [][32]byte
	for _, pk := range order {
		st := accMap[pk]
		switch {
		case st.signer && st.writable:
			sigW = append(sigW, pk)
		case st.signer && !st.writable:
			sigRO = append(sigRO, pk)
		case !st.signer && st.writable:
			nsW = append(nsW, pk)
		default:
			nsRO = append(nsRO, pk)
		}
	}

	accounts := make([][32]byte, 0, len(order))
	accounts = append(accounts, sigW...)
	accounts = append(accounts, sigRO...)
	accounts = append(accounts, nsW...)
	accounts = append(accounts, nsRO...)

	idxOf := make(map[[32]byte]byte, len(accounts))
	for i, pk := range accounts {
		idxOf[pk] = byte(i)
	}

	var msg bytes.Buffer
	msg.WriteByte(byte(len(sigW) + len(sigRO))) // numRequiredSignatures
	msg.WriteByte(byte(len(sigRO)))             // numReadonlySignedAccounts
	msg.WriteByte(byte(len(nsRO)))              // numReadonlyUnsignedAccounts

	appendCompactU16(&msg, len(accounts))
	for _, pk := range accounts {
		msg.Write(pk[:])
	}
	msg.Write(recentBlockhash[:])

	appendCompactU16(&msg, len(ixs))
	for _, ix := range ixs {
		msg.WriteByte(idxOf[ix.ProgramID])
		appendCompactU16(&msg, len(ix.Accounts))
		for _, m := range ix.Accounts {
			msg.WriteByte(idxOf[m.Pubkey])
		}
		appendCompactU16(&msg, len(ix.Data))
		msg.Write(ix.Data)
	}

	msgBytes := msg.Bytes()
	sig := ed25519.Sign(faucetKey, msgBytes)

	var tx bytes.Buffer
	appendCompactU16(&tx, 1) // 1 signature
	tx.Write(sig)
	tx.Write(msgBytes)

	return base64.StdEncoding.EncodeToString(tx.Bytes()), ata, nil
}

// BuildSignedAdminResolveTx builds & signs an Anchor `admin_resolve(final_value_e6: i64)`
// transaction so the backend Polymarket Oracle Relay can settle a devnet market once Polymarket resolves.
func BuildSignedAdminResolveTx(
	authorityKey ed25519.PrivateKey,
	programID [32]byte,
	marketPubkey [32]byte,
	finalValueE6 int64,
	recentBlockhash [32]byte,
) (string, error) {
	if len(authorityKey) != ed25519.PrivateKeySize {
		return "", errors.New("invalid ed25519 private key length")
	}
	var authority [32]byte
	copy(authority[:], authorityKey.Public().(ed25519.PublicKey))

	// Anchor global:admin_resolve discriminator (8 bytes) + final_value_e6 (i64 LE) = 16 bytes
	discSum := sha256.Sum256([]byte("global:admin_resolve"))
	ixData := make([]byte, 16)
	copy(ixData[0:8], discSum[:8])
	binary.LittleEndian.PutUint64(ixData[8:16], uint64(finalValueE6))

	// Canonical account order: [authority (signer, ro), market (nonsigner, w), programID (nonsigner, ro)]
	accounts := [][32]byte{authority, marketPubkey, programID}

	var msg bytes.Buffer
	msg.WriteByte(1) // numRequiredSignatures
	msg.WriteByte(0) // numReadonlySignedAccounts (fee payer must be writable)
	msg.WriteByte(1) // numReadonlyUnsignedAccounts (programID)

	appendCompactU16(&msg, len(accounts))
	for _, pk := range accounts {
		msg.Write(pk[:])
	}
	msg.Write(recentBlockhash[:])

	appendCompactU16(&msg, 1) // 1 instruction
	msg.WriteByte(2)          // programID index
	appendCompactU16(&msg, 2) // 2 accounts
	msg.WriteByte(0)          // authority
	msg.WriteByte(1)          // market
	appendCompactU16(&msg, len(ixData))
	msg.Write(ixData)

	msgBytes := msg.Bytes()
	sig := ed25519.Sign(authorityKey, msgBytes)

	var tx bytes.Buffer
	appendCompactU16(&tx, 1)
	tx.Write(sig)
	tx.Write(msgBytes)

	return base64.StdEncoding.EncodeToString(tx.Bytes()), nil
}

// BuildSignedSettleAndCloseEmptyMarketTx atomically runs `admin_resolve` + `close_settled_market`
// for 0-trade 5-minute rounds so the ~0.0075 SOL rent is recycled automatically.
func BuildSignedSettleAndCloseEmptyMarketTx(
	authorityKey ed25519.PrivateKey,
	programID [32]byte,
	usdcMint [32]byte,
	marketPubkey [32]byte,
	finalValueE6 int64,
	recentBlockhash [32]byte,
) (string, error) {
	if len(authorityKey) != ed25519.PrivateKeySize {
		return "", errors.New("invalid ed25519 private key length")
	}
	var authority [32]byte
	copy(authority[:], authorityKey.Public().(ed25519.PublicKey))

	vaultPda, _, err := FindProgramAddress([][]byte{[]byte("vault"), marketPubkey[:]}, programID)
	if err != nil {
		return "", err
	}
	lpPosPda, err := DerivePositionPDA(programID, marketPubkey, 0)
	if err != nil {
		return "", err
	}
	authUsdc, err := DeriveAssociatedTokenAddress(authority, usdcMint)
	if err != nil {
		return "", err
	}
	tokProg, _ := DecodePubkey(TokenProgramID)

	resDisc := sha256.Sum256([]byte("global:admin_resolve"))
	resData := make([]byte, 16)
	copy(resData[0:8], resDisc[:8])
	binary.LittleEndian.PutUint64(resData[8:16], uint64(finalValueE6))

	closeDisc := sha256.Sum256([]byte("global:close_settled_market"))
	closeData := make([]byte, 8)
	copy(closeData[0:8], closeDisc[:8])

	// Accounts ordered canonically:
	// [0] authority (signer, w)
	// [1] market (ns, w)
	// [2] vault (ns, w)
	// [3] lp_position (ns, w)
	// [4] authority_usdc (ns, w)
	// [5] token_program (ns, ro)
	// [6] programID (ns, ro)
	accounts := [][32]byte{authority, marketPubkey, vaultPda, lpPosPda, authUsdc, tokProg, programID}

	var msg bytes.Buffer
	msg.WriteByte(1) // numRequiredSignatures
	msg.WriteByte(0) // numReadonlySignedAccounts
	msg.WriteByte(2) // numReadonlyUnsignedAccounts (token_program, programID)

	appendCompactU16(&msg, len(accounts))
	for _, pk := range accounts {
		msg.Write(pk[:])
	}
	msg.Write(recentBlockhash[:])

	appendCompactU16(&msg, 2) // 2 instructions

	// Ix 1: admin_resolve(authority, market)
	msg.WriteByte(6)          // programID
	appendCompactU16(&msg, 2) // 2 accounts
	msg.WriteByte(0)          // authority
	msg.WriteByte(1)          // market
	appendCompactU16(&msg, len(resData))
	msg.Write(resData)

	// Ix 2: close_settled_market(authority, market, vault, lp_position, authority_usdc, token_program)
	msg.WriteByte(6)          // programID
	appendCompactU16(&msg, 6) // 6 accounts
	msg.WriteByte(0)          // authority
	msg.WriteByte(1)          // market
	msg.WriteByte(2)          // vault
	msg.WriteByte(3)          // lp_position
	msg.WriteByte(4)          // authority_usdc
	msg.WriteByte(5)          // token_program
	appendCompactU16(&msg, len(closeData))
	msg.Write(closeData)

	msgBytes := msg.Bytes()
	sig := ed25519.Sign(authorityKey, msgBytes)

	var tx bytes.Buffer
	appendCompactU16(&tx, 1)
	tx.Write(sig)
	tx.Write(msgBytes)

	return base64.StdEncoding.EncodeToString(tx.Bytes()), nil
}

const (
	RentSysvarID    = "SysvarRent111111111111111111111111111111111"
	ComputeBudgetID = "ComputeBudget111111111111111111111111111111"
)

func writeI128FP(buf []byte, val float64) {
	// Convert float64 to signed I80F48 (val * 2^48) in 16-byte little-endian two's complement
	scaled := math.Round(val * I80F48Scale)
	neg := scaled < 0
	if neg {
		scaled = -scaled
	}
	hi := uint64(math.Floor(scaled / math.Ldexp(1.0, 64)))
	lo := uint64(scaled - float64(hi)*math.Ldexp(1.0, 64))
	if neg {
		lo = ^lo + 1
		hi = ^hi
		if lo == 0 {
			hi++
		}
	}
	binary.LittleEndian.PutUint64(buf[0:8], lo)
	binary.LittleEndian.PutUint64(buf[8:16], hi)
}

type InitMarketTxParams struct {
	MarketID              uint64
	ExpiryUnix            int64
	B0Micro               uint64
	Mu0                   float64
	Sigma0                float64
	Gamma                 float64
	FeeRate               float64
	MaxPositionCollateral uint64
	MaxMarketVault        uint64
	ScaleMode             uint8 // 0 = Log, 1 = Linear
	Category              uint8 // 0 = Crypto, 1 = Political, 2 = Macro, 3 = Other
}

// BuildSignedInitMarketTx builds & signs a Solana transaction that creates a new Xigma Market PDA
// with a 400,000 CU compute budget so the Cloudflare Cron can auto-roll 5-minute markets.
func BuildSignedInitMarketTx(
	authorityKey ed25519.PrivateKey,
	programID [32]byte,
	usdcMint [32]byte,
	p InitMarketTxParams,
	recentBlockhash [32]byte,
) (string, [32]byte, error) {
	if len(authorityKey) != ed25519.PrivateKeySize {
		return "", [32]byte{}, errors.New("invalid ed25519 private key length")
	}
	var authority [32]byte
	copy(authority[:], authorityKey.Public().(ed25519.PublicKey))

	marketPda, err := DeriveMarketPDA(programID, authority, p.MarketID)
	if err != nil {
		return "", [32]byte{}, err
	}
	vaultPda, _, err := FindProgramAddress([][]byte{[]byte("vault"), marketPda[:]}, programID)
	if err != nil {
		return "", [32]byte{}, err
	}
	lpPosPda, err := DerivePositionPDA(programID, marketPda, 0)
	if err != nil {
		return "", [32]byte{}, err
	}
	authUsdc, err := DeriveAssociatedTokenAddress(authority, usdcMint)
	if err != nil {
		return "", [32]byte{}, err
	}

	sysProg, _ := DecodePubkey(SystemProgramID)
	tokProg, _ := DecodePubkey(TokenProgramID)
	rentSys, _ := DecodePubkey(RentSysvarID)
	cbProg, _ := DecodePubkey(ComputeBudgetID)

	// Instruction 1: ComputeBudget SetComputeUnitLimit(400_000) -> [2, u32 LE]
	cbData := make([]byte, 5)
	cbData[0] = 2
	binary.LittleEndian.PutUint32(cbData[1:5], 400_000)
	ixCB := Instruction{ProgramID: cbProg, Data: cbData}

	// Instruction 2: SPL Token MintTo(B0Micro) to authority ATA so devnet pools never run dry
	mintData := make([]byte, 9)
	mintData[0] = 7 // SPL Token Instruction::MintTo
	binary.LittleEndian.PutUint64(mintData[1:9], p.B0Micro)
	ixMint := Instruction{
		ProgramID: tokProg,
		Accounts: []AccountMeta{
			{Pubkey: usdcMint, IsSigner: false, IsWritable: true},
			{Pubkey: authUsdc, IsSigner: false, IsWritable: true},
			{Pubkey: authority, IsSigner: true, IsWritable: false},
		},
		Data: mintData,
	}

	// Instruction 3: Anchor init_market (146 bytes)
	discSum := sha256.Sum256([]byte("global:init_market"))
	initData := make([]byte, 146)
	copy(initData[0:8], discSum[:8])
	binary.LittleEndian.PutUint64(initData[8:16], p.MarketID)
	// [16:48] pyth_feed_id = zeros
	binary.LittleEndian.PutUint64(initData[48:56], uint64(p.ExpiryUnix))
	binary.LittleEndian.PutUint64(initData[56:64], p.B0Micro)
	writeI128FP(initData[64:80], p.Mu0)
	writeI128FP(initData[80:96], p.Sigma0)
	writeI128FP(initData[96:112], p.Gamma)
	writeI128FP(initData[112:128], p.FeeRate)
	binary.LittleEndian.PutUint64(initData[128:136], p.MaxPositionCollateral)
	binary.LittleEndian.PutUint64(initData[136:144], p.MaxMarketVault)
	initData[144] = p.ScaleMode
	initData[145] = p.Category

	ixInit := Instruction{
		ProgramID: programID,
		Accounts: []AccountMeta{
			{Pubkey: authority, IsSigner: true, IsWritable: true},
			{Pubkey: usdcMint, IsSigner: false, IsWritable: false},
			{Pubkey: authUsdc, IsSigner: false, IsWritable: true},
			{Pubkey: marketPda, IsSigner: false, IsWritable: true},
			{Pubkey: vaultPda, IsSigner: false, IsWritable: true},
			{Pubkey: lpPosPda, IsSigner: false, IsWritable: true},
			{Pubkey: tokProg, IsSigner: false, IsWritable: false},
			{Pubkey: sysProg, IsSigner: false, IsWritable: false},
			{Pubkey: rentSys, IsSigner: false, IsWritable: false},
		},
		Data: initData,
	}

	ixs := []Instruction{ixCB, ixMint, ixInit}

	type accState struct {
		pk       [32]byte
		signer   bool
		writable bool
	}
	accMap := map[[32]byte]*accState{}
	var order [][32]byte
	addAcc := func(pk [32]byte, signer, writable bool) {
		if cur, ok := accMap[pk]; ok {
			cur.signer = cur.signer || signer
			cur.writable = cur.writable || writable
			return
		}
		accMap[pk] = &accState{pk: pk, signer: signer, writable: writable}
		order = append(order, pk)
	}
	addAcc(authority, true, true)
	for _, ix := range ixs {
		for _, m := range ix.Accounts {
			addAcc(m.Pubkey, m.IsSigner, m.IsWritable)
		}
		addAcc(ix.ProgramID, false, false)
	}

	var sigW, sigRO, nsW, nsRO [][32]byte
	for _, pk := range order {
		st := accMap[pk]
		switch {
		case st.signer && st.writable:
			sigW = append(sigW, pk)
		case st.signer && !st.writable:
			sigRO = append(sigRO, pk)
		case !st.signer && st.writable:
			nsW = append(nsW, pk)
		default:
			nsRO = append(nsRO, pk)
		}
	}
	accounts := make([][32]byte, 0, len(order))
	accounts = append(accounts, sigW...)
	accounts = append(accounts, sigRO...)
	accounts = append(accounts, nsW...)
	accounts = append(accounts, nsRO...)

	idxOf := make(map[[32]byte]byte, len(accounts))
	for i, pk := range accounts {
		idxOf[pk] = byte(i)
	}

	var msg bytes.Buffer
	msg.WriteByte(byte(len(sigW) + len(sigRO)))
	msg.WriteByte(byte(len(sigRO)))
	msg.WriteByte(byte(len(nsRO)))
	appendCompactU16(&msg, len(accounts))
	for _, pk := range accounts {
		msg.Write(pk[:])
	}
	msg.Write(recentBlockhash[:])

	appendCompactU16(&msg, len(ixs))
	for _, ix := range ixs {
		msg.WriteByte(idxOf[ix.ProgramID])
		appendCompactU16(&msg, len(ix.Accounts))
		for _, m := range ix.Accounts {
			msg.WriteByte(idxOf[m.Pubkey])
		}
		appendCompactU16(&msg, len(ix.Data))
		msg.Write(ix.Data)
	}

	msgBytes := msg.Bytes()
	sig := ed25519.Sign(authorityKey, msgBytes)

	var tx bytes.Buffer
	appendCompactU16(&tx, 1)
	tx.Write(sig)
	tx.Write(msgBytes)

	return base64.StdEncoding.EncodeToString(tx.Bytes()), marketPda, nil
}

// ============================================================================
// Minimal Solana JSON-RPC Client
// ============================================================================

type Client struct {
	RPCURL     string
	HTTPClient *http.Client
}

func NewClient(rpcURL string) *Client {
	return &Client{
		RPCURL:     rpcURL,
		HTTPClient: &http.Client{},
	}
}

type rpcRequest struct {
	JSONRPC string `json:"jsonrpc"`
	ID      int    `json:"id"`
	Method  string `json:"method"`
	Params  any    `json:"params"`
}

type rpcResponse struct {
	Result json.RawMessage `json:"result"`
	Error  *struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

func (c *Client) call(ctx context.Context, method string, params any) (json.RawMessage, error) {
	body, err := json.Marshal(rpcRequest{
		JSONRPC: "2.0",
		ID:      1,
		Method:  method,
		Params:  params,
	})
	if err != nil {
		return nil, err
	}
	for attempt := 0; attempt < 2; attempt++ {
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.RPCURL, bytes.NewReader(body))
		if err != nil {
			return nil, err
		}
		req.Header.Set("Content-Type", "application/json")
		resp, err := c.HTTPClient.Do(req)
		if err != nil {
			return nil, err
		}
		raw, readErr := io.ReadAll(resp.Body)
		resp.Body.Close()
		if readErr != nil {
			return nil, readErr
		}
		if resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode >= 500 {
			if attempt == 0 {
				continue
			}
			return nil, fmt.Errorf("rpc %s http %d", method, resp.StatusCode)
		}
		var out rpcResponse
		if err := json.Unmarshal(raw, &out); err != nil {
			return nil, fmt.Errorf("rpc %s http %d: %w", method, resp.StatusCode, err)
		}
		if out.Error != nil {
			return nil, fmt.Errorf("rpc %s error %d: %s", method, out.Error.Code, out.Error.Message)
		}
		return out.Result, nil
	}
	return nil, fmt.Errorf("rpc %s failed", method)
}

func (c *Client) GetProgramAccountsByDisc(ctx context.Context, programID, accountName string) ([]struct {
	Pubkey string
	Data   []byte
}, error) {
	disc := AccountDiscriminator(accountName)
	params := []any{
		programID,
		map[string]any{
			"encoding": "base64",
			"filters": []any{
				map[string]any{
					"memcmp": map[string]any{
						"offset": 0,
						"bytes":  Base58Encode(disc[:]),
					},
				},
			},
		},
	}
	res, err := c.call(ctx, "getProgramAccounts", params)
	if err != nil {
		return nil, err
	}
	var items []struct {
		Pubkey  string `json:"pubkey"`
		Account struct {
			Data []string `json:"data"`
		} `json:"account"`
	}
	if err := json.Unmarshal(res, &items); err != nil {
		return nil, err
	}
	out := make([]struct {
		Pubkey string
		Data   []byte
	}, 0, len(items))
	for _, it := range items {
		if len(it.Account.Data) == 0 {
			continue
		}
		b, err := base64.StdEncoding.DecodeString(it.Account.Data[0])
		if err != nil {
			continue
		}
		out = append(out, struct {
			Pubkey string
			Data   []byte
		}{Pubkey: it.Pubkey, Data: b})
	}
	return out, nil
}

func (c *Client) GetMultipleAccounts(ctx context.Context, pubkeys []string) ([]struct {
	Pubkey string
	Data   []byte
}, error) {
	if len(pubkeys) == 0 {
		return nil, nil
	}
	const batchSize = 5
	type chunkRes struct {
		items []struct {
			Pubkey string
			Data   []byte
		}
		err error
	}
	numChunks := (len(pubkeys) + batchSize - 1) / batchSize
	results := make([]chunkRes, numChunks)

	sem := make(chan struct{}, 2)
	var wg sync.WaitGroup
	for ci := 0; ci < numChunks; ci++ {
		start := ci * batchSize
		end := start + batchSize
		if end > len(pubkeys) {
			end = len(pubkeys)
		}
		chunk := pubkeys[start:end]
		wg.Add(1)
		go func(idx int, keys []string) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()

			params := []any{
				keys,
				map[string]any{
					"encoding":   "base64",
					"commitment": "confirmed",
				},
			}
			res, err := c.call(ctx, "getMultipleAccounts", params)
			if err != nil {
				results[idx].err = err
				return
			}
			var parsed struct {
				Value []*struct {
					Data []string `json:"data"`
				} `json:"value"`
			}
			if err := json.Unmarshal(res, &parsed); err != nil {
				results[idx].err = err
				return
			}
			items := make([]struct {
				Pubkey string
				Data   []byte
			}, 0, len(parsed.Value))
			for i, acc := range parsed.Value {
				if acc == nil || len(acc.Data) == 0 || i >= len(keys) {
					continue
				}
				b, err := base64.StdEncoding.DecodeString(acc.Data[0])
				if err != nil {
					continue
				}
				items = append(items, struct {
					Pubkey string
					Data   []byte
				}{Pubkey: keys[i], Data: b})
			}
			results[idx].items = items
		}(ci, chunk)
	}
	wg.Wait()

	out := make([]struct {
		Pubkey string
		Data   []byte
	}, 0, len(pubkeys))
	for _, r := range results {
		if r.err != nil {
			return nil, r.err
		}
		out = append(out, r.items...)
	}
	return out, nil
}

func (c *Client) GetLatestBlockhash(ctx context.Context) ([32]byte, error) {
	var bh [32]byte
	res, err := c.call(ctx, "getLatestBlockhash", []any{map[string]string{"commitment": "confirmed"}})
	if err != nil {
		return bh, err
	}
	var parsed struct {
		Value struct {
			Blockhash string `json:"blockhash"`
		} `json:"value"`
	}
	if err := json.Unmarshal(res, &parsed); err != nil {
		return bh, err
	}
	b, err := Base58Decode(parsed.Value.Blockhash)
	if err != nil || len(b) != 32 {
		return bh, errors.New("invalid blockhash from RPC")
	}
	copy(bh[:], b)
	return bh, nil
}

func (c *Client) GetBalance(ctx context.Context, pubkey string) (uint64, error) {
	res, err := c.call(ctx, "getBalance", []any{pubkey, map[string]string{"commitment": "confirmed"}})
	if err != nil {
		return 0, err
	}
	var parsed struct {
		Value uint64 `json:"value"`
	}
	if err := json.Unmarshal(res, &parsed); err != nil {
		return 0, err
	}
	return parsed.Value, nil
}

func (c *Client) GetTokenBalance(ctx context.Context, ataPubkey string) (uint64, error) {
	res, err := c.call(ctx, "getTokenAccountBalance", []any{ataPubkey, map[string]string{"commitment": "confirmed"}})
	if err != nil {
		return 0, err
	}
	var parsed struct {
		Value struct {
			Amount string `json:"amount"`
		} `json:"value"`
	}
	if err := json.Unmarshal(res, &parsed); err != nil {
		return 0, err
	}
	var amt uint64
	fmt.Sscanf(parsed.Value.Amount, "%d", &amt)
	return amt, nil
}

func (c *Client) SendTransaction(ctx context.Context, txBase64 string) (string, error) {
	res, err := c.call(ctx, "sendTransaction", []any{
		txBase64,
		map[string]any{
			"encoding":            "base64",
			"preflightCommitment": "confirmed",
		},
	})
	if err != nil {
		return "", err
	}
	var sig string
	if err := json.Unmarshal(res, &sig); err != nil {
		return "", err
	}
	return sig, nil
}
