# Finding and checking settlement evidence

This guide is for people who use RevMarket markets. It shows how to find a market's evidence digest, get the exact evidence file, check it on Windows, and understand a missing or mismatched result.

You do not need a wallet, a sign-in, a secret key, test funds or a paid service. The commands below read public Testnet data, save the evidence file you download, and submit no transactions. Nobody needs your secret key or recovery phrase to check evidence, so never share them.

## How it works

When a market settles, the settlement operator saves the evidence as a small JSON file. The market contract stores the SHA-256 digest of that file: 64 hexadecimal characters that change if even one byte of the file changes. The digest is written once and cannot be edited later.

To check evidence, hash your copy of the file and compare the result with the digest on chain. A match proves that you have the same bytes the operator committed. It does not prove that the outcome is correct or that the sources were honest.

## Before you start

You need:

- Windows PowerShell. Open the Start menu, type `PowerShell` and press Enter. Administrator rights are not needed.
- The market ID, which is the number after `#` in the market link. For `/event/will-xlm-rise#12`, type `12` without the `#`.
- The contract ID, which starts with `C` and has 56 characters. The app shows it on the Settings page as **Contract**.

To practise first, use the values already in the commands below. They point to a real Testnet market whose evidence is stored in this repository. It is a test fixture, not a real-world event.

Paste each block into the same PowerShell window, in order. Later steps reuse values from earlier ones.

## Step 1: Find the digest

### In PowerShell

Paste this block once. It adds a command that reads one market from the public Stellar Testnet RPC.

```powershell
function Get-MarketEvidence([string]$ContractId, [string]$MarketId) {
  $ErrorActionPreference = 'Stop'
  $ContractId = $ContractId.Trim()
  if ($MarketId -notmatch '^[0-9]+$') { throw 'Type the market ID as a plain number, for example 12 and not #12.' }
  if ($ContractId -cnotmatch '^C[A-Z2-7]{55}$') { throw 'Not a contract ID: expected C followed by 55 characters.' }
  # Decode the contract ID, then build the storage key of Market(<id>) in that contract.
  $bits = -join ($ContractId.ToCharArray() | ForEach-Object { [Convert]::ToString('ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.IndexOf($_), 2).PadLeft(5, '0') })
  $contractHex = -join (1..32 | ForEach-Object { [Convert]::ToByte($bits.Substring($_ * 8, 8), 2).ToString('x2') })
  $keyHex = '0000000600000001' + $contractHex + '0000001000000001000000020000000f000000064d61726b6574000000000003' + ([uint32]$MarketId).ToString('x8') + '00000001'
  $key = [Convert]::ToBase64String([byte[]](0..($keyHex.Length / 2 - 1) | ForEach-Object { [Convert]::ToByte($keyHex.Substring($_ * 2, 2), 16) }))
  $body = @{ jsonrpc = '2.0'; id = 1; method = 'getLedgerEntries'; params = @{ keys = @($key); xdrFormat = 'json' } } | ConvertTo-Json -Depth 5
  $reply = Invoke-RestMethod -Uri 'https://soroban-testnet.stellar.org' -Method Post -ContentType 'application/json' -Body $body
  if (-not $reply.result) { throw "The RPC did not answer the lookup. $($reply.error.message)" }
  if (-not $reply.result.entries) { throw 'No market found. Check the contract ID and market ID.' }
  $data = $reply.result.entries[0].dataJson.contract_data
  if ($data.contract -cne $ContractId) { throw 'The contract ID has a typo. Copy it again.' }
  $m = @{}
  foreach ($f in $data.val.map) { $m[$f.key.symbol] = @($f.val.PSObject.Properties)[0].Value }
  [pscustomobject]@{
    contractId = $ContractId; marketId = [uint32]$MarketId; question = $m.question; closesAt = $m.closes_at
    closeTime = [DateTimeOffset]::FromUnixTimeSeconds($m.closes_at).ToString('u')
    kind = @($m.kind | ForEach-Object { @($_.PSObject.Properties)[0].Value }) -join ' '
    status = $m.status; outcome = $m.outcome; confidence = $m.confidence; digest = $m.evidence
  }
}
```

Then look up your market. Replace the contract ID and the market ID (`0`) with your own. Run it again whenever you switch to another market:

```powershell
$market = $null
$market = Get-MarketEvidence 'CCRZ7JKPNKRLPJO5XWF5WBBDOIU3UXCNP3PDEQ3YHYV4CVDC6WTHZ323' 0
$market | Format-List
```

For the practice market this prints:

```text
contractId : CCRZ7JKPNKRLPJO5XWF5WBBDOIU3UXCNP3PDEQ3YHYV4CVDC6WTHZ323
marketId   : 0
question   : Integration fixture: deterministic YES (not a real-world event)
closesAt   : 1793201196
closeTime  : 2026-10-28 15:26:36Z
kind       : Event
status     : 2
outcome    : 0
confidence : 9000
digest     : 7a52df7e56ccf05cef40ec4f8e2958f779b24824855a82091731e7d7a4360051
```

### In the app

Open the market page and scroll to **Settlement evidence**. The digest is next to **On-chain digest**. The app shows sample markets when no contract is configured, when the contract has no markets yet, or when it cannot read the network. Sample markets have no real evidence, so if a digest is unexpectedly missing or all zeros, check it in PowerShell.

### What the status and digest tell you

| `status` | `digest` | Meaning |
|---|---|---|
| `0` or `1` | all zeros | Not settled, so there is nothing to check yet. If more than 24 hours have passed since `closeTime` (UTC), the market can no longer settle. It is refundable and will not get evidence. |
| `2` | a real digest | Settled. Continue with step 2. |
| `3` | all zeros | Refundable because nobody settled it in time. No evidence was recorded, and refunds do not need any. |
| `3` | a real digest | Settled, but nobody had staked on the winning side, so stakes are refundable. The app does not offer a file check for these markets. Use PowerShell instead. |

`outcome` is `0` for YES and `1` for NO. Ignore it when the digest is all zeros, because `0` is also the starting value.

## Step 2: Get the exact file

Only the digest is on chain. The file stays with the settlement operator, and RevMarket has no public evidence archive. Ask the operator who runs the market, for example:

```text
Please send me the settlement evidence for this RevMarket Testnet market
as an unmodified file attachment.
Contract ID: ...
Market ID: ...
Evidence digest: ...
```

Operators can produce the file with the command described in [EVIDENCE_EXPORT.md](EVIDENCE_EXPORT.md).

For the practice market, download the file from this repository:

```powershell
$file = "$HOME\Downloads\$($market.digest).json"
Invoke-WebRequest -UseBasicParsing -OutFile $file -Uri "https://raw.githubusercontent.com/Altacon-Labs/RevMarket/main/docs/smoke-evidence/$($market.digest).json"
```

Some operators may also run a RevMarket API that serves evidence files. If yours gives you an API address, put it in place of `https://api.example.org`:

```powershell
$file = "$HOME\Downloads\$($market.digest).json"
Invoke-WebRequest -UseBasicParsing -OutFile $file -Uri "https://api.example.org/api/evidence/$($market.digest)"
```

If a download shows a red error, you do not have the file yet, so do not go on to step 3.

If you received the file another way, tell PowerShell where it is. In File Explorer, hold Shift, right-click the file and choose **Copy as path**. The copied path already includes quotation marks:

```powershell
$file = "C:\Users\you\Downloads\evidence.json"
```

Keep the file exactly as you received it. The file name does not matter, but the bytes do. These change the bytes and cause a mismatch:

- saving the file again from an editor
- copying the text into a new file
- writing it with `>` or `Out-File` in PowerShell
- saving a GitHub page instead of the raw file

## Step 3: Check the file

This block compares the file's digest with the one on chain. Only if they match does it compare the file's contents with the market.

```powershell
$actual = $evidence = $null
if (-not $market) {
  'NOT CHECKED: look up the market in step 1 first'
} elseif ($market.digest -match '^0+$') {
  'NO EVIDENCE RECORDED: the digest is all zeros'
} elseif (-not $file -or -not (Test-Path -LiteralPath $file -PathType Leaf)) {
  "FILE NOT FOUND: $file"
} else {
  $actual = "$((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash)".ToLower()
  "File:     $actual"
  "On chain: $($market.digest)"
  if (-not $actual) {
    'COULD NOT READ THE FILE'
  } elseif ($actual -ne $market.digest) {
    'MISMATCH'
  } else {
    'MATCH'
    $evidence = Get-Content -LiteralPath $file -Raw -Encoding UTF8 | ConvertFrom-Json
    "Same contract ID: $([string]$evidence.contractId -ceq [string]$market.contractId)"
    "Same market ID:   $([string]$evidence.marketId -ceq [string]$market.marketId)"
    "Same close time:  $([string]$evidence.closesAt -ceq [string]$market.closesAt)"
    "Question in file:  $($evidence.question)"
    "Question on chain: $($market.question)"
    "Decision in file:  $($evidence.decision | ConvertTo-Json -Compress)"
    "Outcome on chain:  $($market.outcome) ($($market.kind))"
    $evidence.observations | Format-List
  }
}
```

For the practice market the output starts with:

```text
File:     7a52df7e56ccf05cef40ec4f8e2958f779b24824855a82091731e7d7a4360051
On chain: 7a52df7e56ccf05cef40ec4f8e2958f779b24824855a82091731e7d7a4360051
MATCH
Same contract ID: True
Same market ID:   True
Same close time:  True
Question in file:  Integration fixture: deterministic YES (not a real-world event)
Question on chain: Integration fixture: deterministic YES (not a real-world event)
Decision in file:  {"outcome":0,"confidence":9000}
Outcome on chain:  0 (Event)
```

To see only the file's digest, run `Get-FileHash -LiteralPath $file`. It prints uppercase letters, which is not a mismatch. Commands for Linux and macOS are in [EVIDENCE_EXPORT.md](EVIDENCE_EXPORT.md#verifying-a-received-file).

## Step 4: Compare the details

After `MATCH`, the next three lines should all say `True`, and the two questions should be the same. The on-chain question shows accented letters and symbols as codes such as `\xc3\xa1`. That is only how the RPC prints them. If that makes the questions hard to compare, use the file check in the app, which compares the full text.

Then compare the decision in the file with the outcome on chain:

- **Event market:** `outcome` in the decision should equal the outcome on chain, where `0` is YES and `1` is NO. A `confidence` of `9000` means 90%.
- **Price market:** the decision is a price in USD multiplied by 100,000,000, so `"8512345678901"` is 85,123.45678901 USD. The target is the last number in brackets on the outcome line, in the same units. The outcome is YES only if the price is above the target. An equal price is NO.

The rest of the output lists what each source reported. Times are in Unix seconds, like `closesAt`.

## Checking in the app instead

On a settled market, the **Settlement evidence** panel has a file picker labelled **Select the exported v1 evidence JSON**. Choose the file, and the app compares the digest and then the contract ID, market ID, question and close time. The file stays in your browser and is not uploaded.

The app does not compare the decision in the file with the outcome on chain. Use steps 3 and 4 for that.

## What the result means

| Result | What it means | What to do |
|---|---|---|
| `MATCH`, and step 4 agrees | You have the exact file the operator committed for this market. | Read the sources and judge the outcome yourself. |
| `MISMATCH`, or **Integrity check failed** in the app | This is not the committed file. The usual causes are the wrong market or a file that was saved again. It is not proof of tampering. | Follow the steps below. |
| `MATCH`, but step 4 disagrees or the contents cannot be read. In the app, **Binding check failed** or a message that the file is not valid evidence. | The operator committed a file that does not fit this market. Choosing the wrong file does not cause this, because the digest already matched. | Keep the file and both values, and ask the operator to explain. |
| `NO EVIDENCE RECORDED` | The market has not settled, or it became refundable without being settled. | See the table in step 1. |
| `FILE NOT FOUND` or `COULD NOT READ THE FILE` | PowerShell could not open the file. | Check the path, and close any program that is using the file. |
| The operator or API has no file | The evidence cannot be checked. This does not show that the outcome is wrong, but you cannot see what it was based on. | Ask the operator to look in their backups. The file cannot be rebuilt from the chain. |
| `No market found` in step 1 | The contract ID or market ID is wrong, or Testnet was reset. | Check both IDs. |
| Another error in step 1 | The contract ID has a typo, or the network request failed. | Copy the ID again, check your connection and retry. |

If you get a mismatch:

1. Check that the contract ID and market ID are the ones you meant, and run step 1 again.
2. Download the file again, or ask for a new copy sent as an attachment.
3. Run step 3 on the new file before you open it.
4. If it still does not match, treat the evidence as unverified. Send the operator the contract ID, market ID and both digests.

An API address can also return an error instead of a file. `404` means that server does not have the file. `503` means its evidence storage is not set up or not available. Neither says anything about the outcome.

## Limitations

- A match proves only that the bytes are the ones committed on chain. A single trusted resolver chooses the outcome, and the contract has no way to dispute or reverse it.
- The operator holds the file. The [retention policy](EVIDENCE_RETENTION_BACKUP.md) asks operators to keep it for at least 180 days, but nothing on chain enforces that.
- This guide covers v1 evidence, the only format the settlement worker writes today. The [v2 format](EVIDENCE_V2.md) is defined, but there are no v2 settlements to check yet. Export of v2 files ([#141](https://github.com/Altacon-Labs/RevMarket/issues/141)) and evidence status labels on market pages ([#137](https://github.com/Altacon-Labs/RevMarket/issues/137)) are still open.
- A v1 file does not record the network, the price target or the settlement transaction.
- Everything here is on Stellar Testnet, which can be reset. After a reset the practice market is gone, but the practice file still has the same digest.
- The PowerShell commands were tested in Windows PowerShell 5.1. Step 1 depends on the public RPC's JSON format, which can change.

For other project limits, see [LIMITATIONS.md](LIMITATIONS.md).
