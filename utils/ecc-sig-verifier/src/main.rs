#[macro_use]
extern crate rocket;
use std::{env, str::FromStr};

use anchor_lang::{
  prelude::{borsh, Pubkey},
  AnchorDeserialize, AnchorSerialize,
};
use helium_crypto::{KeyType, Network, PublicKey, Verify};
use prost::Message as _;
use rocket::{
  http::Status,
  serde::{json::Json, Deserialize, Serialize},
  State,
};
use solana_sdk::{
  borsh0_10::try_from_slice_unchecked,
  bs58,
  compute_budget::{self, ComputeBudgetInstruction},
  instruction::CompiledInstruction,
  message::VersionedMessage,
  pubkey,
  signature::{read_keypair_file, Signature},
  signer::{Signer, SignerError},
  transaction::VersionedTransaction,
};

/// The `dao` account of the helium sub daos program for the HNT mint.
const HNT_DAO: Pubkey = pubkey!("BQ3MCuTT5zVBhNfQ4SjMh3NPVhFy73MPV8rjfq5d1zie");
/// The lookup tables that Helium clients load common accounts from: the first table, and the
/// table that replaced it with the same accounts at the same entries.
const COMMON_LOOKUP_TABLES: [Pubkey; 2] = [
  pubkey!("43eY9L2spbM2b1MPDFFBStUiFGt29ziZ1nc1xbpzsfVt"),
  pubkey!("Gfnhg9cf97YGLxvHK785zuK5GKEuBw8Y1W1YPo1i3QjL"),
];
/// The environment variable that names more lookup tables to accept, comma separated. A cluster
/// whose clients use another table with `HNT_DAO` at the same entry sets it.
const EXTRA_LOOKUP_TABLES_VAR: &str = "EXTRA_LOOKUP_TABLES";
/// The entry of `HNT_DAO` in each of `COMMON_LOOKUP_TABLES`. A lookup table only grows, so an
/// entry keeps its index for as long as the table exists.
const COMMON_LOOKUP_TABLE_HNT_DAO_INDEX: u8 = 28;
/// The positions of the dao and the recipient in the accounts of `issue_data_only_entity_v0`,
/// in the order the program declares them.
const ISSUE_DATA_ONLY_DAO_ACCOUNT: usize = 7;
const ISSUE_DATA_ONLY_RECIPIENT_ACCOUNT: usize = 10;
/// A helium key in binary form is this many tag bytes, then the key bytes.
const HELIUM_KEY_TAG_LEN: usize = 1;

#[derive(Serialize)]
#[serde(crate = "rocket::serde")]
struct HealthResponse {
  pub ok: bool,
}

#[get("/health")]
fn health() -> Json<HealthResponse> {
  Json(HealthResponse { ok: true })
}

#[derive(Deserialize)]
#[serde(crate = "rocket::serde")]
struct VerifyRequest<'a> {
  // hex encoded solana transaction
  pub transaction: &'a str,
  // hex encoded signed message
  pub msg: &'a str,
  // hex encoded signature
  pub signature: &'a str,
}

#[derive(Serialize)]
#[serde(crate = "rocket::serde")]
struct VerifyResult {
  // hex encoded solana transaction
  pub transaction: String,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Default)]
pub struct IssueEntityArgsV0 {
  pub entity_key: Vec<u8>,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Default)]
pub struct IssueDataOnlyEntityArgsV0 {
  pub entity_key: Vec<u8>,
}

/// The add gateway transaction of the Helium proto definitions. A gateway signs it with every
/// signature field empty.
#[derive(Clone, PartialEq, prost::Message)]
struct BlockchainTxnAddGatewayV1 {
  #[prost(bytes = "vec", tag = "1")]
  owner: Vec<u8>,
  #[prost(bytes = "vec", tag = "2")]
  gateway: Vec<u8>,
  #[prost(bytes = "vec", tag = "3")]
  owner_signature: Vec<u8>,
  #[prost(bytes = "vec", tag = "4")]
  gateway_signature: Vec<u8>,
  #[prost(bytes = "vec", tag = "5")]
  payer: Vec<u8>,
  #[prost(bytes = "vec", tag = "6")]
  payer_signature: Vec<u8>,
  #[prost(uint64, tag = "7")]
  staking_fee: u64,
  #[prost(uint64, tag = "8")]
  fee: u64,
}

struct ExistingSigner {
  pub signature: Signature,
  pub pubkey: Pubkey,
}

impl Signer for ExistingSigner {
  fn try_pubkey(&self) -> Result<Pubkey, SignerError> {
    Ok(self.pubkey)
  }

  fn try_sign_message(&self, _message: &[u8]) -> Result<Signature, SignerError> {
    Ok(self.signature)
  }

  fn is_interactive(&self) -> bool {
    false
  }
}

#[post("/verify", format = "application/json", data = "<verify>")]
async fn verify(
  verify: Json<VerifyRequest<'_>>,
  lookup_tables: &State<LookupTables>,
) -> Result<Json<VerifyResult>, Status> {
  let solana_txn_hex = hex::decode(verify.transaction).map_err(|e| {
    error!("failed to decode transaction: {:?}", e);
    Status::BadRequest
  })?;
  let solana_txn: VersionedTransaction = bincode::deserialize(&solana_txn_hex).map_err(|e| {
    error!("failed to deserialize tx: {:?}", e);
    Status::BadRequest
  })?;

  // From here on every program id is a static account key, and there is one signature per
  // required signer, each for a static account key.
  solana_txn.sanitize(true).map_err(|e| {
    error!("invalid transaction: {:?}", e);
    Status::BadRequest
  })?;
  let account_keys = solana_txn.message.static_account_keys();
  let program_id = |ixn: &CompiledInstruction| account_keys[usize::from(ixn.program_id_index)];
  let compute_budget_ixn = |ixn: &CompiledInstruction| {
    (program_id(ixn) == compute_budget::id())
      .then(|| try_from_slice_unchecked::<ComputeBudgetInstruction>(&ixn.data).ok())
      .flatten()
  };

  // The verifier signs a compute unit limit and a compute unit price followed by the issue
  // instruction, and nothing else.
  let ixn = match solana_txn.message.instructions() {
    [limit, price, issue]
      if matches!(
        compute_budget_ixn(limit),
        Some(ComputeBudgetInstruction::SetComputeUnitLimit(_))
      ) && matches!(
        compute_budget_ixn(price),
        Some(ComputeBudgetInstruction::SetComputeUnitPrice(_))
      ) =>
    {
      issue
    }
    _ => {
      error!("Unexpected instructions");
      return Err(Status::BadRequest);
    }
  };

  let keypair = read_keypair_file(env::var("ANCHOR_WALLET").unwrap_or("keypair.json".to_string()))
    .map_err(|_| {
      error!("failed to read keypair");
      Status::InternalServerError
    })?;

  if !is_read_only_signer(&solana_txn.message, &keypair.pubkey()) {
    error!("Verifier is not a read-only signer");
    return Err(Status::BadRequest);
  }

  // Verify it's entity manager instruction
  if program_id(ixn) != Pubkey::from_str("hemjuPXBpNvggtaUnN1MwT3wrdhttKEfosTcc2P9Pg8").unwrap() {
    error!("Pubkey mismatch");
    return Err(Status::BadRequest);
  }

  // Verify it's issue_entity or issue_data_only_entity
  let issue_sighash = sighash("global", "issue_entity_v0");
  let issue_do_sighash = sighash("global", "issue_data_only_entity_v0");
  let discriminator = ixn.data.get(..8);
  if discriminator != Some(&issue_sighash[..]) && discriminator != Some(&issue_do_sighash[..]) {
    error!("Sighash mismatch");
    return Err(Status::BadRequest);
  }

  let entity_key = if discriminator == Some(&issue_sighash[..]) {
    IssueEntityArgsV0::try_from_slice(&ixn.data[8..]).map(|args| args.entity_key)
  } else {
    IssueDataOnlyEntityArgsV0::try_from_slice(&ixn.data[8..]).map(|args| args.entity_key)
  }
  .map_err(|e| {
    error!("Failed to decode instruction: {:?}", e);
    Status::BadRequest
  })?;
  let pubkey = mainnet_entity_key(&entity_key).ok_or_else(|| {
    error!("Entity key is not a canonical mainnet key");
    Status::BadRequest
  })?;
  info!("pubkey: {:?}", pubkey.to_string());

  // Verify the ecc signature against the message
  let msg = hex::decode(verify.msg).map_err(|_| Status::BadRequest)?;
  if discriminator == Some(&issue_do_sighash[..]) {
    // The program takes the recipient of a data-only issue as given, so the message has to be
    // the add gateway transaction this gateway signed for this recipient.
    let add_gateway = BlockchainTxnAddGatewayV1::decode(&msg[..]).map_err(|e| {
      error!("failed to decode add gateway: {:?}", e);
      Status::BadRequest
    })?;
    if !(add_gateway.owner_signature.is_empty()
      && add_gateway.gateway_signature.is_empty()
      && add_gateway.payer_signature.is_empty())
    {
      error!("Add gateway is not in its signing form");
      return Err(Status::BadRequest);
    }
    if add_gateway.gateway != pubkey.to_vec() {
      error!("Add gateway is for another gateway");
      return Err(Status::BadRequest);
    }
    let owner = PublicKey::try_from(&add_gateway.owner[..]).map_err(|e| {
      error!("failed to parse add gateway owner: {:?}", e);
      Status::BadRequest
    })?;
    // Only a mainnet Ed25519 key is a Solana wallet: a tag byte, then the 32 key bytes.
    let recipient = ixn
      .accounts
      .get(ISSUE_DATA_ONLY_RECIPIENT_ACCOUNT)
      .and_then(|index| account_keys.get(usize::from(*index)));
    if owner.key_type() != KeyType::Ed25519
      || owner.network != Network::MainNet
      || recipient.map(Pubkey::as_ref) != Some(&owner.to_vec()[HELIUM_KEY_TAG_LEN..])
    {
      error!("Add gateway owner is not the recipient");
      return Err(Status::BadRequest);
    }
    // The gateway signed for the Helium network, so the issue has to be for the HNT dao. The
    // message names it as a static key, or loads it from its entry of a common lookup table.
    let dao_is_hnt = ixn
      .accounts
      .get(ISSUE_DATA_ONLY_DAO_ACCOUNT)
      .map(|index| usize::from(*index))
      .map_or(false, |index| match account_keys.get(index) {
        Some(key) => *key == HNT_DAO,
        None => loaded_account(&solana_txn.message, index).map_or(false, |(table, entry)| {
          lookup_tables.0.contains(&table) && entry == COMMON_LOOKUP_TABLE_HNT_DAO_INDEX
        }),
      });
    if !dao_is_hnt {
      error!("Dao is not the HNT dao");
      return Err(Status::BadRequest);
    }
  }
  let signature = hex::decode(verify.signature).map_err(|_| Status::BadRequest)?;
  pubkey.verify(&msg, &signature).map_err(|e| {
    error!("failed to verify signature: {:?}", e);
    Status::BadRequest
  })?;

  // Sign the solana transaction
  let existing_signers_count = solana_txn.signatures.len() - 1;
  let existing_signers: Vec<ExistingSigner> = (0..existing_signers_count)
    .map(|s| ExistingSigner {
      signature: solana_txn.signatures[s],
      pubkey: account_keys[s],
    })
    .collect();
  let mut signers: Vec<&dyn Signer> = existing_signers.iter().map(|s| s as &dyn Signer).collect();
  signers.push(&keypair);
  let new_tx = VersionedTransaction::try_new(solana_txn.message, &signers).map_err(|e| {
    error!("failed to sign transaction: {:?}", e);
    Status::BadRequest
  })?;

  let serialized_txn = hex::encode(&bincode::serialize(&new_tx).map_err(|e| {
    error!("failed to serialize transaction: {:?}", e);
    Status::BadRequest
  })?);

  Ok(Json(VerifyResult {
    transaction: serialized_txn,
  }))
}

/// The mainnet key `entity_key` encodes, when it is that key's canonical encoding. The program
/// keys an entity by these raw bytes, so any other encoding of the same key would be a second
/// entity.
fn mainnet_entity_key(entity_key: &[u8]) -> Option<PublicKey> {
  let keystr = bs58::encode(entity_key).into_string();
  PublicKey::from_str(&keystr)
    .ok()
    .filter(|pubkey| pubkey.network == Network::MainNet && pubkey.to_string() == keystr)
}

/// The lookup table and the entry in it that give account `index` of `message`, when a table
/// loads that account. A message numbers its loaded accounts after its static keys: the
/// writable entries of every table in order, then the read-only entries of every table in order.
fn loaded_account(message: &VersionedMessage, index: usize) -> Option<(Pubkey, u8)> {
  let lookups = message.address_table_lookups()?;
  let writable = lookups.iter().flat_map(|lookup| {
    lookup
      .writable_indexes
      .iter()
      .map(|entry| (lookup.account_key, *entry))
  });
  let readonly = lookups.iter().flat_map(|lookup| {
    lookup
      .readonly_indexes
      .iter()
      .map(|entry| (lookup.account_key, *entry))
  });
  writable
    .chain(readonly)
    .nth(index.checked_sub(message.static_account_keys().len())?)
}

/// Read-only signers follow the writable signers in the account keys, and the runtime requires
/// the fee payer to be writable, so a read-only signer is never the fee payer and no instruction
/// can debit it.
fn is_read_only_signer(message: &VersionedMessage, key: &Pubkey) -> bool {
  let header = message.header();
  let num_signers = usize::from(header.num_required_signatures);
  let read_only_signers =
    num_signers.saturating_sub(usize::from(header.num_readonly_signed_accounts))..num_signers;
  matches!(
    message.static_account_keys().iter().position(|k| k == key),
    Some(index) if read_only_signers.contains(&index)
  )
}

/// The lookup tables whose `HNT_DAO` entry a data-only issue may load its dao from.
struct LookupTables(Vec<Pubkey>);

/// `COMMON_LOOKUP_TABLES`, then the tables in `extra` (comma separated). An invalid key in
/// `extra` is an error, so a typo stops the server at start.
fn lookup_tables(extra: Option<&str>) -> Result<LookupTables, String> {
  let extra = extra
    .unwrap_or_default()
    .split(',')
    .map(str::trim)
    .filter(|key| !key.is_empty())
    .map(|key| Pubkey::from_str(key).map_err(|e| format!("{EXTRA_LOOKUP_TABLES_VAR} {key}: {e}")))
    .collect::<Result<Vec<_>, _>>()?;
  Ok(LookupTables(
    COMMON_LOOKUP_TABLES.into_iter().chain(extra).collect(),
  ))
}

fn build_rocket(lookup_tables: LookupTables) -> rocket::Rocket<rocket::Build> {
  rocket::build()
    .manage(lookup_tables)
    .mount("/", routes![health, verify])
}

#[launch]
fn rocket() -> _ {
  let extra = env::var(EXTRA_LOOKUP_TABLES_VAR).ok();
  let tables = lookup_tables(extra.as_deref()).unwrap_or_else(|e| panic!("{e}"));
  build_rocket(tables)
}

pub fn sighash(namespace: &str, name: &str) -> [u8; 8] {
  let preimage = format!("{}:{}", namespace, name);

  let mut sighash = [0u8; 8];
  sighash
    .copy_from_slice(&anchor_lang::solana_program::hash::hash(preimage.as_bytes()).to_bytes()[..8]);
  sighash
}

#[cfg(test)]
mod tests {
  use std::sync::Once;

  use helium_crypto::{KeyTag, KeyType, Keypair as EccKeypair, Sign};
  use rocket::{http::ContentType, local::blocking::Client};
  use solana_sdk::{
    hash::{hash, Hash},
    instruction::{AccountMeta, Instruction},
    message::{
      v0::{self, MessageAddressTableLookup},
      Message, MessageHeader,
    },
    signature::{keypair_from_seed, write_keypair_file, Keypair},
  };

  use super::*;

  // An RSA entity key issued on mainnet.
  const RSA_ENTITY_KEY: &str = "1trSusewwjw41wwqDPiqphgiKrzqgzcyA81QLzNcpQxu17SY1yUiUQ6Muw1BvE3gYN4f5hpLafNorgX752h9md9CzrzkcVMfcY9pZKktWyXCnPRTzNerqPWhbU5NPMLdZdoQJYFi4sJncHH9eCXnLa3CasLpotEqH9ZkQ35tzyL66WmDvDNpUxvppB8jENZ3uSZWJ72x1f4WcFCm2uKX2QR849MyBFw9f6Njusk9Yatzf737X4sPoU7G6AyPkNaeLQ4yvAct5KHncmZWz6xCCTCB1Qc92CRPu7p5rG4TA3NV7hiVmn7DeRL7JDcn5WTr4wtXFfAT8ykr1UN7v7yrj8EbvwjZ2L3yvmAzyyYFJQoh19";

  static WRITE_VERIFIER_KEYPAIR: Once = Once::new();

  // The handler reads its keypair from ANCHOR_WALLET, so every test writes the same one there.
  fn verifier() -> Keypair {
    let keypair = keypair_from_seed(&[7; 32]).expect("derive verifier keypair");
    WRITE_VERIFIER_KEYPAIR.call_once(|| {
      let path = env::temp_dir().join(format!("ecc-sig-verifier-test-{}.json", std::process::id()));
      write_keypair_file(&keypair, &path).expect("write verifier keypair");
      env::set_var("ANCHOR_WALLET", &path);
    });
    keypair
  }

  fn gateway(seed: u8) -> EccKeypair {
    EccKeypair::generate_from_entropy(KeyTag::default(), &[seed; 32])
      .expect("derive gateway keypair")
  }

  // The gateway whose signature every request carries.
  fn signing_gateway() -> EccKeypair {
    gateway(9)
  }

  // The canonical entity key bytes: version byte, key, checksum.
  fn entity_key(gateway: &EccKeypair) -> Vec<u8> {
    bs58::decode(gateway.public_key().to_string())
      .into_vec()
      .expect("decode gateway key")
  }

  // A mainnet compact ECC key in binary form: tag byte, then key.
  fn compact_key() -> Vec<u8> {
    let tag = KeyTag {
      network: Network::MainNet,
      key_type: KeyType::EccCompact,
    };
    // Not every seed gives a point with a compact form; this one does.
    EccKeypair::generate_from_entropy(tag, &[5; 32])
      .expect("derive compact keypair")
      .public_key()
      .to_vec()
  }

  // The wallet every test issue names as its recipient. Its 32 bytes are also the key bytes of
  // `compact_key`.
  fn recipient() -> Pubkey {
    Pubkey::try_from(&compact_key()[1..]).expect("32 key bytes")
  }

  // A Solana key as the mainnet Ed25519 Helium key an add gateway carries: tag byte, then key.
  fn helium_key(key: &Pubkey) -> Vec<u8> {
    [&[1][..], key.as_ref()].concat()
  }

  // One length-delimited field in the protobuf wire format. Every value here is shorter than 128
  // bytes, so its length is one byte.
  fn bytes_field(number: u8, value: &[u8]) -> Vec<u8> {
    assert!(value.len() < 128);
    let mut field = vec![number << 3 | 2, value.len() as u8];
    field.extend_from_slice(value);
    field
  }

  // The signing form of an add gateway transaction: `owner` is field 1 and `gateway` is field 2.
  fn add_gateway(owner: &[u8], gateway: &EccKeypair) -> Vec<u8> {
    [
      bytes_field(1, owner),
      bytes_field(2, &gateway.public_key().to_vec()),
    ]
    .concat()
  }

  fn issue_data(gateway: &EccKeypair) -> Vec<u8> {
    issue_data_for(entity_key(gateway))
  }

  fn issue_data_for(entity_key: Vec<u8>) -> Vec<u8> {
    let mut data = sighash("global", "issue_data_only_entity_v0").to_vec();
    data.extend(
      IssueDataOnlyEntityArgsV0 { entity_key }
        .try_to_vec()
        .expect("serialize issue args"),
    );
    data
  }

  // The HNT DAO: the `dao` PDA of the sub daos program for the HNT mint.
  fn hnt_dao() -> Pubkey {
    Pubkey::from_str("BQ3MCuTT5zVBhNfQ4SjMh3NPVhFy73MPV8rjfq5d1zie").expect("parse dao")
  }

  // The lookup table Helium clients load common accounts from. Its entry 28 is the HNT DAO.
  fn common_table() -> Pubkey {
    Pubkey::from_str("43eY9L2spbM2b1MPDFFBStUiFGt29ziZ1nc1xbpzsfVt").expect("parse table")
  }

  // The lookup table that replaced it. It holds the same accounts at the same entries.
  fn later_common_table() -> Pubkey {
    Pubkey::from_str("Gfnhg9cf97YGLxvHK785zuK5GKEuBw8Y1W1YPo1i3QjL").expect("parse table")
  }

  fn hem_ix(payer: &Pubkey, data: &[u8]) -> Instruction {
    hem_ix_for_dao(payer, data, &hnt_dao())
  }

  // The accounts of a data-only issue in program order, up to the recipient at index 10. The
  // dao is at index 7.
  fn hem_ix_for_dao(payer: &Pubkey, data: &[u8], dao: &Pubkey) -> Instruction {
    let mut accounts = vec![
      AccountMeta::new(*payer, true),
      AccountMeta::new_readonly(verifier().pubkey(), true),
    ];
    accounts.extend((2..7).map(|_| AccountMeta::new_readonly(Pubkey::new_unique(), false)));
    accounts.push(AccountMeta::new_readonly(*dao, false));
    accounts.extend((8..10).map(|_| AccountMeta::new_readonly(Pubkey::new_unique(), false)));
    accounts.push(AccountMeta::new_readonly(recipient(), false));
    Instruction::new_with_bytes(
      Pubkey::from_str("hemjuPXBpNvggtaUnN1MwT3wrdhttKEfosTcc2P9Pg8").expect("parse program id"),
      data,
      accounts,
    )
  }

  fn issue_ix(payer: &Pubkey, gateway: &EccKeypair) -> Instruction {
    hem_ix(payer, &issue_data(gateway))
  }

  fn compute_limit() -> Instruction {
    ComputeBudgetInstruction::set_compute_unit_limit(200_000)
  }

  fn compute_price() -> Instruction {
    ComputeBudgetInstruction::set_compute_unit_price(1)
  }

  fn transaction(fee_payer: &Pubkey, instructions: &[Instruction]) -> VersionedTransaction {
    let message = Message::new(instructions, Some(fee_payer));
    VersionedTransaction {
      signatures: vec![Signature::default(); usize::from(message.header.num_required_signatures)],
      message: VersionedMessage::Legacy(message),
    }
  }

  // A request carrying a valid signature from `signing_gateway`.
  fn request(transaction: &VersionedTransaction) -> String {
    request_signed_by(transaction, &signing_gateway())
  }

  // A request carrying the add gateway `gateway` signed for the test recipient.
  fn request_signed_by(transaction: &VersionedTransaction, gateway: &EccKeypair) -> String {
    request_with_msg(
      transaction,
      &add_gateway(&helium_key(&recipient()), gateway),
      gateway,
    )
  }

  fn request_with_msg(
    transaction: &VersionedTransaction,
    msg: &[u8],
    gateway: &EccKeypair,
  ) -> String {
    format!(
      r#"{{"transaction":"{}","msg":"{}","signature":"{}"}}"#,
      hex::encode(bincode::serialize(transaction).expect("serialize transaction")),
      hex::encode(msg),
      hex::encode(gateway.sign(msg).expect("sign msg")),
    )
  }

  // The shape clients send, so only the fee payer and the `payer` account vary.
  fn issue_request(fee_payer: &Pubkey, payer: &Pubkey) -> String {
    request(&transaction(
      fee_payer,
      &[
        compute_limit(),
        compute_price(),
        issue_ix(payer, &signing_gateway()),
      ],
    ))
  }

  fn post(body: String) -> Status {
    post_with_tables(body, None)
  }

  // The status for `body` from a server that also accepts the tables in `extra`.
  fn post_with_tables(body: String, extra: Option<&str>) -> Status {
    Client::tracked(build_rocket(lookup_tables(extra).expect("parse tables")))
      .expect("build client")
      .post("/verify")
      .header(ContentType::JSON)
      .body(body)
      .dispatch()
      .status()
  }

  // The transaction the handler returns for a request it accepts.
  fn post_for_transaction(body: String) -> VersionedTransaction {
    let client = Client::tracked(build_rocket(lookup_tables(None).expect("parse tables")))
      .expect("build client");
    let response = client
      .post("/verify")
      .header(ContentType::JSON)
      .body(body)
      .dispatch();
    assert_eq!(response.status(), Status::Ok);
    let json: rocket::serde::json::Value = response.into_json().expect("read response");
    let transaction = json["transaction"].as_str().expect("transaction field");
    bincode::deserialize(&hex::decode(transaction).expect("decode transaction"))
      .expect("deserialize transaction")
  }

  #[test]
  fn signs_as_a_read_only_signer() {
    let owner = Pubkey::new_unique();
    let signed = post_for_transaction(issue_request(&owner, &owner));
    let verifier = verifier().pubkey();
    let slot = signed
      .message
      .static_account_keys()
      .iter()
      .position(|k| *k == verifier)
      .expect("verifier key");
    assert!(signed.signatures[slot].verify(verifier.as_ref(), &signed.message.serialize()));
  }

  #[test]
  fn keeps_the_fee_payer_signature() {
    let fee_payer = Keypair::new();
    let mut tx = transaction(
      &fee_payer.pubkey(),
      &[
        compute_limit(),
        compute_price(),
        issue_ix(&fee_payer.pubkey(), &signing_gateway()),
      ],
    );
    tx.signatures[0] = fee_payer.sign_message(&tx.message.serialize());
    let signed = post_for_transaction(request(&tx));
    assert_eq!(signed.signatures[0], tx.signatures[0]);
  }

  // The status of a v0 data-only issue with `lookups`, whose dao is account `dao` of the
  // message. The recipient pays, so it is a static key. Index 4 is the first loaded account.
  fn lookup_status(lookups: Vec<MessageAddressTableLookup>, dao: u8) -> Status {
    lookup_status_with_tables(lookups, dao, None)
  }

  // As `lookup_status`, from a server that also accepts the tables in `extra`.
  fn lookup_status_with_tables(
    lookups: Vec<MessageAddressTableLookup>,
    dao: u8,
    extra: Option<&str>,
  ) -> Status {
    let accounts = vec![0, 1, 4, 4, 4, 4, 4, dao, 4, 4, 0];
    let message = v0::Message {
      header: MessageHeader {
        num_required_signatures: 2,
        num_readonly_signed_accounts: 1,
        num_readonly_unsigned_accounts: 2,
      },
      account_keys: vec![
        recipient(),
        verifier().pubkey(),
        compute_budget::id(),
        Pubkey::from_str("hemjuPXBpNvggtaUnN1MwT3wrdhttKEfosTcc2P9Pg8").expect("parse program id"),
      ],
      recent_blockhash: Hash::default(),
      instructions: vec![
        CompiledInstruction::new_from_raw_parts(2, compute_limit().data, vec![]),
        CompiledInstruction::new_from_raw_parts(2, compute_price().data, vec![]),
        CompiledInstruction::new_from_raw_parts(3, issue_data(&signing_gateway()), accounts),
      ],
      address_table_lookups: lookups,
    };
    let transaction = VersionedTransaction {
      signatures: vec![Signature::default(); 2],
      message: VersionedMessage::V0(message),
    };
    post_with_tables(request(&transaction), extra)
  }

  // Two tables. A message numbers its loaded accounts after its 4 static keys: the writable
  // entries of every table, then the read-only entries of every table. So account 4 is entry 3
  // of the other table, 5 its entry 28, 6 its entry 1, 7 entry 0 of the common table and 8 its
  // entry 28.
  fn two_tables() -> Vec<MessageAddressTableLookup> {
    vec![
      MessageAddressTableLookup {
        account_key: Pubkey::new_unique(),
        writable_indexes: vec![3],
        readonly_indexes: vec![28, 1],
      },
      MessageAddressTableLookup {
        account_key: common_table(),
        writable_indexes: vec![],
        readonly_indexes: vec![0, 28],
      },
    ]
  }

  #[test]
  fn signs_an_issue_that_loads_the_dao_from_its_entry_of_the_common_lookup_table() {
    assert_eq!(lookup_status(two_tables(), 8), Status::Ok);
    // As a writable entry, it is the first loaded account.
    let writable = vec![MessageAddressTableLookup {
      account_key: common_table(),
      writable_indexes: vec![28],
      readonly_indexes: vec![0],
    }];
    assert_eq!(lookup_status(writable, 4), Status::Ok);
  }

  #[test]
  fn signs_an_issue_that_loads_the_dao_from_its_entry_of_the_later_common_lookup_table() {
    let lookups = vec![MessageAddressTableLookup {
      account_key: later_common_table(),
      writable_indexes: vec![],
      readonly_indexes: vec![28],
    }];
    assert_eq!(lookup_status(lookups, 4), Status::Ok);
  }

  #[test]
  fn signs_an_issue_that_loads_the_dao_from_its_entry_of_a_configured_lookup_table() {
    let table = Pubkey::new_unique();
    let lookups = || {
      vec![MessageAddressTableLookup {
        account_key: table,
        writable_indexes: vec![],
        readonly_indexes: vec![28],
      }]
    };
    let extra = format!(" {}, {} ", Pubkey::new_unique(), table);
    assert_eq!(
      lookup_status_with_tables(lookups(), 4, Some(&extra)),
      Status::Ok
    );
    assert_eq!(lookup_status(lookups(), 4), Status::BadRequest);
  }

  #[test]
  fn refuses_to_start_with_an_invalid_configured_lookup_table() {
    assert!(lookup_tables(Some("not-a-key")).is_err());
    assert_eq!(
      lookup_tables(Some("")).expect("parse tables").0,
      COMMON_LOOKUP_TABLES.to_vec()
    );
  }

  #[test]
  fn refuses_a_dao_loaded_from_another_entry_of_the_common_lookup_table() {
    assert_eq!(lookup_status(two_tables(), 7), Status::BadRequest);
  }

  #[test]
  fn refuses_a_dao_loaded_from_another_lookup_table() {
    assert_eq!(lookup_status(two_tables(), 5), Status::BadRequest);
  }

  #[test]
  fn refuses_non_helium_dao() {
    let owner = Pubkey::new_unique();
    let transaction = transaction(
      &owner,
      &[
        compute_limit(),
        compute_price(),
        hem_ix_for_dao(
          &owner,
          &issue_data(&signing_gateway()),
          &Pubkey::new_unique(),
        ),
      ],
    );
    assert_eq!(post(request(&transaction)), Status::BadRequest);
  }

  #[test]
  fn signs_an_issue_entity_for_any_msg_its_gateway_signed() {
    let owner = Pubkey::new_unique();
    let mut data = sighash("global", "issue_entity_v0").to_vec();
    data.extend(
      IssueEntityArgsV0 {
        entity_key: entity_key(&signing_gateway()),
      }
      .try_to_vec()
      .expect("serialize issue args"),
    );
    let transaction = transaction(
      &owner,
      &[compute_limit(), compute_price(), hem_ix(&owner, &data)],
    );
    assert_eq!(
      post(request_with_msg(
        &transaction,
        b"add gateway",
        &signing_gateway()
      )),
      Status::Ok
    );
  }

  // The status of a data-only issue for `signing_gateway` whose request carries `msg` under a
  // valid signature from that gateway.
  fn msg_status(msg: &[u8]) -> Status {
    let owner = Pubkey::new_unique();
    let transaction = transaction(
      &owner,
      &[
        compute_limit(),
        compute_price(),
        issue_ix(&owner, &signing_gateway()),
      ],
    );
    post(request_with_msg(&transaction, msg, &signing_gateway()))
  }

  #[test]
  fn refuses_msg_owner_other_than_recipient() {
    let other = helium_key(&Pubkey::new_unique());
    assert_eq!(
      msg_status(&add_gateway(&other, &signing_gateway())),
      Status::BadRequest
    );
  }

  #[test]
  fn refuses_msg_owner_of_another_key_type_or_network() {
    // The recipient's bytes as a mainnet compact ECC key and as a testnet Ed25519 key.
    let testnet = [&[0x11][..], recipient().as_ref()].concat();
    for owner in [compact_key(), testnet] {
      assert_eq!(
        msg_status(&add_gateway(&owner, &signing_gateway())),
        Status::BadRequest,
        "{owner:?}"
      );
    }
  }

  #[test]
  fn refuses_msg_for_another_gateway() {
    assert_eq!(
      msg_status(&add_gateway(&helium_key(&recipient()), &gateway(10))),
      Status::BadRequest
    );
  }

  #[test]
  fn refuses_non_add_gateway_msg() {
    assert_eq!(msg_status(b"add gateway"), Status::BadRequest);
  }

  #[test]
  fn refuses_msg_with_signatures_set() {
    // Fields 3, 4 and 6 are the owner, gateway and payer signatures.
    for number in [3, 4, 6] {
      let msg = [
        add_gateway(&helium_key(&recipient()), &signing_gateway()),
        bytes_field(number, &[1; 64]),
      ]
      .concat();
      assert_eq!(msg_status(&msg), Status::BadRequest, "field {number}");
    }
  }

  #[test]
  fn refuses_to_be_the_fee_payer() {
    let verifier = verifier().pubkey();
    assert_eq!(
      post(issue_request(&verifier, &verifier)),
      Status::BadRequest
    );
  }

  #[test]
  fn refuses_to_be_a_writable_signer() {
    let owner = Pubkey::new_unique();
    assert_eq!(
      post(issue_request(&owner, &verifier().pubkey())),
      Status::BadRequest
    );
  }

  #[test]
  fn refuses_an_issue_sent_to_another_program() {
    let owner = Pubkey::new_unique();
    let issue = Instruction {
      program_id: Pubkey::new_unique(),
      ..issue_ix(&owner, &signing_gateway())
    };
    assert_eq!(
      post(request(&transaction(
        &owner,
        &[compute_limit(), compute_price(), issue],
      ))),
      Status::BadRequest
    );
  }

  fn shape_status(instructions: &[Instruction]) -> Status {
    post(request(&transaction(&Pubkey::new_unique(), instructions)))
  }

  #[test]
  fn refuses_another_instruction_in_place_of_the_compute_unit_limit() {
    let owner = Pubkey::new_unique();
    assert_eq!(
      shape_status(&[
        issue_ix(&owner, &gateway(10)),
        compute_price(),
        issue_ix(&owner, &signing_gateway()),
      ]),
      Status::BadRequest
    );
  }

  #[test]
  fn refuses_another_instruction_in_place_of_the_compute_unit_price() {
    let owner = Pubkey::new_unique();
    assert_eq!(
      shape_status(&[
        compute_limit(),
        issue_ix(&owner, &gateway(10)),
        issue_ix(&owner, &signing_gateway()),
      ]),
      Status::BadRequest
    );
  }

  #[test]
  fn refuses_a_heap_frame_request_in_place_of_the_compute_unit_limit() {
    let owner = Pubkey::new_unique();
    assert_eq!(
      shape_status(&[
        ComputeBudgetInstruction::request_heap_frame(32 * 1024),
        compute_price(),
        issue_ix(&owner, &signing_gateway()),
      ]),
      Status::BadRequest
    );
  }

  #[test]
  fn refuses_compute_unit_limit_data_sent_to_another_program() {
    let owner = Pubkey::new_unique();
    assert_eq!(
      shape_status(&[
        Instruction::new_with_bytes(Pubkey::new_unique(), &compute_limit().data, vec![]),
        compute_price(),
        issue_ix(&owner, &signing_gateway()),
      ]),
      Status::BadRequest
    );
  }

  #[test]
  fn refuses_a_second_compute_unit_limit_in_place_of_the_price() {
    let owner = Pubkey::new_unique();
    assert_eq!(
      shape_status(&[
        compute_limit(),
        compute_limit(),
        issue_ix(&owner, &signing_gateway()),
      ]),
      Status::BadRequest
    );
  }

  #[test]
  fn refuses_a_program_id_index_past_the_account_keys() {
    let owner = Pubkey::new_unique();
    let mut transaction = transaction(
      &owner,
      &[
        compute_limit(),
        compute_price(),
        issue_ix(&owner, &signing_gateway()),
      ],
    );
    let VersionedMessage::Legacy(message) = &mut transaction.message else {
      unreachable!("transaction() builds a legacy message")
    };
    message.instructions[2].program_id_index = 200;
    assert_eq!(post(request(&transaction)), Status::BadRequest);
  }

  #[test]
  fn refuses_a_program_id_loaded_from_a_lookup_table() {
    let owner = Pubkey::new_unique();
    let message = v0::Message {
      header: MessageHeader {
        num_required_signatures: 2,
        num_readonly_signed_accounts: 1,
        num_readonly_unsigned_accounts: 1,
      },
      account_keys: vec![owner, verifier().pubkey(), compute_budget::id()],
      recent_blockhash: Hash::default(),
      instructions: vec![
        CompiledInstruction::new_from_raw_parts(2, compute_limit().data, vec![]),
        CompiledInstruction::new_from_raw_parts(2, compute_price().data, vec![]),
        // Index 3 is the first key the lookup table loads.
        CompiledInstruction::new_from_raw_parts(3, issue_data(&signing_gateway()), vec![0, 1]),
      ],
      address_table_lookups: vec![MessageAddressTableLookup {
        account_key: Pubkey::new_unique(),
        writable_indexes: vec![],
        readonly_indexes: vec![0],
      }],
    };
    let transaction = VersionedTransaction {
      signatures: vec![Signature::default(); 2],
      message: VersionedMessage::V0(message),
    };
    assert_eq!(post(request(&transaction)), Status::BadRequest);
  }

  #[test]
  fn refuses_an_instruction_after_the_issue() {
    let owner = Pubkey::new_unique();
    assert_eq!(
      shape_status(&[
        compute_limit(),
        compute_price(),
        issue_ix(&owner, &signing_gateway()),
        issue_ix(&owner, &gateway(10)),
      ]),
      Status::BadRequest
    );
  }

  #[test]
  fn refuses_a_missing_compute_budget_instruction() {
    let owner = Pubkey::new_unique();
    assert_eq!(
      shape_status(&[compute_price(), issue_ix(&owner, &signing_gateway())]),
      Status::BadRequest
    );
  }

  #[test]
  fn refuses_issue_data_shorter_than_a_discriminator() {
    let owner = Pubkey::new_unique();
    assert_eq!(
      shape_status(&[compute_limit(), compute_price(), hem_ix(&owner, &[1, 2, 3])]),
      Status::BadRequest
    );
  }

  #[test]
  fn refuses_a_transaction_missing_its_signature_slots() {
    let owner = Pubkey::new_unique();
    let mut unsigned = transaction(
      &owner,
      &[
        compute_limit(),
        compute_price(),
        issue_ix(&owner, &signing_gateway()),
      ],
    );
    unsigned.signatures.clear();
    assert_eq!(post(request(&unsigned)), Status::BadRequest);
  }

  #[test]
  fn refuses_a_testnet_entity_key() {
    let owner = Pubkey::new_unique();
    let testnet_gateway = EccKeypair::generate_from_entropy(
      KeyTag {
        network: Network::TestNet,
        key_type: KeyType::Ed25519,
      },
      &[11; 32],
    )
    .expect("derive testnet gateway keypair");
    let transaction = transaction(
      &owner,
      &[
        compute_limit(),
        compute_price(),
        issue_ix(&owner, &testnet_gateway),
      ],
    );
    assert_eq!(
      post(request_signed_by(&transaction, &testnet_gateway)),
      Status::BadRequest
    );
  }

  #[test]
  fn refuses_a_non_canonical_encoding_of_the_signing_key() {
    // The signing key's bytes with one byte appended, under a valid checksum.
    let canonical = entity_key(&signing_gateway());
    let mut payload = canonical[..canonical.len() - 4].to_vec();
    payload.push(0);
    let checksum = hash(hash(&payload).as_ref()).to_bytes();
    payload.extend_from_slice(&checksum[..4]);

    let owner = Pubkey::new_unique();
    assert_eq!(
      shape_status(&[
        compute_limit(),
        compute_price(),
        hem_ix(&owner, &issue_data_for(payload)),
      ]),
      Status::BadRequest
    );
  }

  #[test]
  fn accepts_mainnet_entity_keys_of_every_type_seen_on_chain() {
    // One issued entity key per key type in recent mainnet issue transactions.
    for key in [
      "11vaz66ZZngjVxMw8hYVDGKdTRytXxg7rbzjPLo4YRQ7fbRziPA",
      "13hdUHnVjzu9pc5YjUa4uqfT1ASULC6rMKWKJ33MZaTtxpgW79b",
      RSA_ENTITY_KEY,
    ] {
      let bytes = bs58::decode(key).into_vec().expect("decode entity key");
      assert!(mainnet_entity_key(&bytes).is_some(), "{key}");
    }
  }

  fn message_with_read_only_account(key: &Pubkey) -> VersionedMessage {
    VersionedMessage::Legacy(Message::new(
      &[Instruction::new_with_bytes(
        Pubkey::new_unique(),
        &[],
        vec![AccountMeta::new_readonly(*key, false)],
      )],
      Some(&Pubkey::new_unique()),
    ))
  }

  #[test]
  fn a_read_only_non_signer_is_not_a_read_only_signer() {
    let key = Pubkey::new_unique();
    assert!(!is_read_only_signer(
      &message_with_read_only_account(&key),
      &key
    ));
  }

  #[test]
  fn an_absent_key_is_not_a_read_only_signer() {
    let message = message_with_read_only_account(&Pubkey::new_unique());
    assert!(!is_read_only_signer(&message, &Pubkey::new_unique()));
  }
}
