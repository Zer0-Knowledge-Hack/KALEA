//! Runs the shared vectors of `docs/escrow-test-vectors.json` (docs/escrow-spec.md, section 10).

use super::*;
use kalea_reward_vault::{KaleaRewardVault, KaleaRewardVaultClient};
use serde_json::Value;

const VECTORS: &str = include_str!("../../../../docs/escrow-test-vectors.json");
/// Every requirement name a vector may use, so a misspelled one cannot silently skip a scenario.
const KNOWN: [&str; 3] = ["no_operator", "pinned_config", "arbiter_not_party"];
/// Rules of the specification that this contract implements. A vector that requires another one is skipped.
const IMPLEMENTED: [&str; 3] = ["no_operator", "pinned_config", "arbiter_not_party"];

/// Decimal USDC to base units (7 decimals).
fn units(v: &Value) -> i128 {
    let s = v.as_str().expect("amount");
    let (sign, s) = s.strip_prefix('-').map_or((1, s), |r| (-1, r));
    let (int, frac) = s.split_once('.').unwrap_or((s, ""));
    assert!(frac.len() <= 7, "{s} has more decimals than the token");
    let frac: i128 = std::format!("{frac:0<7}").parse().unwrap();
    sign * (int.parse::<i128>().unwrap() * UNIT + frac)
}

struct Run {
    s: S<'static>,
    side: std::string::String,
    stranger: Address,
    /// Holds no role: the contract has no operator (specification, section 2.1).
    operator: Address,
    new_arbiter: Address,
    old_vault: Address,
    old_fund: Address,
    id: Option<u64>,
}

impl Run {
    fn depositor(&self) -> Address {
        if self.side == "buy" {
            self.s.merchant.clone()
        } else {
            self.s.user.clone()
        }
    }

    fn recipient(&self) -> Address {
        if self.side == "buy" {
            self.s.user.clone()
        } else {
            self.s.merchant.clone()
        }
    }

    fn who(&self, role: &str) -> Address {
        match role {
            "depositor" => self.depositor(),
            "recipient" => self.recipient(),
            "arbiter" => self.s.arbiter.clone(),
            "new_arbiter" => self.new_arbiter.clone(),
            "admin" => self.s.admin.clone(),
            "operator" => self.operator.clone(),
            "stranger" => self.stranger.clone(),
            other => panic!("unknown role {other}"),
        }
    }

    /// Calls the contract with only `by`'s signature, and returns the specification error name.
    fn call(
        &self,
        by: Option<&Address>,
        name: &str,
        args: soroban_sdk::Vec<soroban_sdk::Val>,
    ) -> Option<std::string::String> {
        let env = &self.s.env;
        match by {
            Some(by) => env.mock_auths(&[MockAuth {
                address: by,
                invoke: &MockAuthInvoke {
                    contract: &self.s.esc.address,
                    fn_name: name,
                    args: args.clone(),
                    sub_invokes: &[],
                },
            }]),
            None => env.set_auths(&[]),
        }
        let result = env.try_invoke_contract::<soroban_sdk::Val, Error>(
            &self.s.esc.address,
            &Symbol::new(env, name),
            args,
        );
        // The account whose signature the contract demands. `cancel` and `dispute` take the signer as an argument.
        let required = match name {
            "mark_paid" => Some(self.recipient()),
            "release" => Some(self.depositor()),
            "resolve" => Some(self.s.arbiter.clone()),
            _ => None,
        };
        match result {
            Ok(_) => None,
            Err(Ok(e)) => Some(std::format!("{e:?}")),
            // A missing signature fails in the host, not with a contract error. Any other host failure is a bug.
            Err(Err(e)) => {
                assert!(
                    required.is_some() && required.as_ref() != by,
                    "{name}: unexpected host error {e:?}"
                );
                Some("NotAllowed".into())
            }
        }
    }

    fn step(&mut self, step: &Value, defaults: &Value) -> Option<std::string::String> {
        let get = |k: &str| step.get(k).unwrap_or(&defaults[k]).clone();
        let by = step.get("by").map(|r| self.who(r.as_str().unwrap()));
        let env = self.s.env.clone();
        let action = step["do"].as_str().unwrap();
        if action == "lock" {
            env.mock_all_auths();
            let party = |k: &str, default: Address| {
                step.get(k)
                    .map_or(default, |r| self.who(r.as_str().unwrap()))
            };
            let mut p = params(
                &self.s,
                &self.depositor(),
                &party("recipient", self.recipient()),
                &party("merchant", self.s.merchant.clone()),
                get("reference").as_u64().unwrap() as u8,
            );
            p.recipient_amount = units(&get("recipient_amount"));
            p.reward = units(&get("reward"));
            p.insurance = units(&get("insurance"));
            p.payment_timeout = get("payment_timeout").as_u64().unwrap();
            p.confirmation_timeout = get("confirmation_timeout").as_u64().unwrap();
            return match self.s.esc.try_lock(&p) {
                Ok(id) => {
                    self.id = Some(id.unwrap());
                    None
                }
                Err(e) => Some(std::format!("{:?}", e.expect("contract error"))),
            };
        }
        match action {
            "advance" => advance(&self.s, step["seconds"].as_u64().unwrap()),
            "pause" => {
                env.mock_all_auths();
                self.s.esc.set_paused(&true);
            }
            "rotate_payouts" => {
                env.mock_all_auths();
                let vault = env.register(
                    KaleaRewardVault,
                    (
                        self.s.admin.clone(),
                        self.s.arbiter.clone(),
                        self.s.usdc.address.clone(),
                        self.s.fund.clone(),
                    ),
                );
                KaleaRewardVaultClient::new(&env, &vault).set_escrow(&self.s.esc.address);
                self.s.esc.set_reward_vault(&vault);
                self.s.esc.set_insurance_fund(&Address::generate(&env));
            }
            "rotate_arbiter" => {
                env.mock_all_auths();
                self.s.esc.set_arbiter(&self.new_arbiter);
            }
            _ => {
                let id = self.id.expect("a lock comes first");
                return match action {
                    "mark_paid" => self.call(by.as_ref(), action, (id, ev(&self.s)).into_val(&env)),
                    "release" => self.call(by.as_ref(), action, (id,).into_val(&env)),
                    "expire" => self.call(None, action, (id,).into_val(&env)),
                    "cancel" | "dispute" => self.call(
                        by.as_ref(),
                        action,
                        (id, by.clone().unwrap()).into_val(&env),
                    ),
                    "resolve" => {
                        let paid = step["fiat_paid"].as_bool().unwrap();
                        self.call(by.as_ref(), action, (id, paid).into_val(&env))
                    }
                    other => panic!("unknown action {other}"),
                };
            }
        }
        None
    }

    fn balances(&self) -> [(&'static str, i128); 4] {
        let b = |a: &Address| self.s.usdc.balance(a);
        [
            ("depositor", b(&self.depositor())),
            ("recipient", b(&self.recipient())),
            ("reward_vault", b(&self.old_vault)),
            ("insurance_fund", b(&self.old_fund)),
        ]
    }
}

#[test]
fn shared_vectors() {
    let doc: Value = serde_json::from_str(VECTORS).unwrap();
    let (mut ran, mut skipped) = (0, std::vec::Vec::new());
    for v in doc["vectors"].as_array().unwrap() {
        let name = v["name"].as_str().unwrap();
        let requires = v["requires"].as_array().cloned().unwrap_or_default();
        for r in &requires {
            let r = r.as_str().unwrap();
            assert!(KNOWN.contains(&r), "{name}: unknown requirement {r}");
        }
        let missing = requires
            .iter()
            .any(|r| !IMPLEMENTED.contains(&r.as_str().unwrap()));
        if missing {
            skipped.push(name);
            continue;
        }
        let s = setup();
        let mut run = Run {
            side: v["side"].as_str().unwrap().into(),
            stranger: Address::generate(&s.env),
            operator: Address::generate(&s.env),
            new_arbiter: Address::generate(&s.env),
            old_vault: s.vault.clone(),
            old_fund: s.fund.clone(),
            id: None,
            s,
        };
        let start = run.balances();
        for (i, step) in v["steps"].as_array().unwrap().iter().enumerate() {
            let got = run.step(step, &doc["defaults"]);
            let want = step.get("error").map(|e| e.as_str().unwrap().into());
            assert_eq!(got, want, "{name}: step {i}");
        }
        for ((party, before), (_, after)) in start.iter().zip(run.balances()) {
            let want = units(&v["expect"]["balances"][*party]);
            assert_eq!(after - before, want, "{name}: {party}");
        }
        match v["expect"]["status"].as_str() {
            Some(want) => {
                let got = match status(&run.s, run.id.unwrap()) {
                    Status::EscrowLocked => "escrow_locked",
                    Status::FiatSent => "fiat_sent",
                    Status::Disputed => "disputed",
                    Status::Released => "released",
                    Status::Cancelled => "cancelled",
                    Status::Expired => "expired",
                };
                assert_eq!(got, want, "{name}: status");
            }
            None => assert_eq!(run.id, None, "{name}: no order"),
        }
        ran += 1;
    }
    std::println!("vectors: {ran} run, skipped: {skipped:?}");
}
