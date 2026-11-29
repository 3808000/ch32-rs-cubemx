// CH582M 板端熵源。每次启动在 RF 和应用 ADC 初始化前运行一次。
export const ENTROPY_RS_TPL = `// 由 ch32-rs-CubeMX 生成 —— 重新导出会覆盖本文件
#[cfg(not(test))]
use ch5xx_hal::{adc::{Adc, Config}, peripherals::ADC, Peri};
use sha2::{Digest, Sha256};
#[cfg(not(test))]
use wchble::time::InstantUs;
use zeroize::{Zeroize, Zeroizing};

#[cfg(not(test))]
const PERIOD_US: u32 = 500;
#[cfg(not(test))]
const LATE_US: u32 = 20;
const WINDOW: u16 = 1024;
// SP 800-90B RCT/APT，按每样本 0.5 bit 的下限与 alpha=2^-30 计算。
const REPEAT_CUTOFF: u16 = 61;
const PROPORTION_CUTOFF: u16 = 810;

#[derive(Debug, PartialEq, Eq)]
pub(super) enum EntropyError {
    Adc,
    #[cfg(not(test))]
    Timing,
    Repetition,
    Proportion,
}

#[derive(Default)]
struct Health {
    previous: u8,
    repeated: u16,
    reference: u8,
    matches: u16,
    position: u16,
}

impl Health {
    fn observe(&mut self, bit: u8) -> Result<(), EntropyError> {
        if bit == self.previous {
            self.repeated += 1;
        } else {
            self.previous = bit;
            self.repeated = 1;
        }
        if self.repeated >= REPEAT_CUTOFF {
            return Err(EntropyError::Repetition);
        }
        if self.position == 0 {
            self.reference = bit;
            self.matches = 0;
        }
        if bit == self.reference {
            self.matches += 1;
            if self.matches >= PROPORTION_CUTOFF {
                return Err(EntropyError::Proportion);
            }
        }
        self.position = (self.position + 1) % WINDOW;
        Ok(())
    }
}

fn condition(mut sample: impl FnMut() -> Result<u16, EntropyError>) -> Result<Zeroizing<[u8; 32]>, EntropyError> {
    let mut health = Health::default();
    for _ in 0..WINDOW {
        health.observe((sample()? & 1) as u8)?;
    }

    let mut raw = Zeroizing::new([0u8; WINDOW as usize / 8]);
    for byte in raw.iter_mut() {
        for _ in 0..8 {
            let bit = (sample()? & 1) as u8;
            health.observe(bit)?;
            *byte = (*byte << 1) | bit;
        }
    }
    let mut digest = Sha256::digest(&*raw);
    let mut seed = Zeroizing::new([0; 32]);
    seed.copy_from_slice(&digest);
    digest.as_mut_slice().zeroize();
    Ok(seed)
}

#[cfg(not(test))]
#[inline(never)]
pub(super) fn collect(
    clock: &impl InstantUs,
    peripheral: Peri<'_, ADC>,
) -> Result<Zeroizing<[u8; 32]>, EntropyError> {
    let mut adc = Adc::new(peripheral, Config::default());
    let mut temperature = adc.enable_temperature();
    let mut deadline = clock.now_us().wrapping_add(6_000);
    condition(|| {
        let mut now = clock.now_us();
        while (now.wrapping_sub(deadline) as i32) < 0 {
            core::hint::spin_loop();
            now = clock.now_us();
        }
        if now.wrapping_sub(deadline) > LATE_US {
            return Err(EntropyError::Timing);
        }
        deadline = deadline.wrapping_add(PERIOD_US);
        adc.blocking_read(&mut temperature).map_err(|_| EntropyError::Adc)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stuck_source_stops_at_repetition_cutoff() {
        let mut reads = 0;
        let outcome = condition(|| {
            reads += 1;
            Ok(0)
        });
        assert!(matches!(outcome, Err(EntropyError::Repetition)));
        assert_eq!(reads, 61);
    }

    #[test]
    fn biased_source_stops_at_proportion_cutoff() {
        let mut reads = 0;
        let outcome = condition(|| {
            reads += 1;
            Ok(u16::from(reads % 5 == 0))
        });
        assert!(matches!(outcome, Err(EntropyError::Proportion)));
        assert_eq!(reads, 1012);
    }

    #[test]
    fn conditioner_uses_only_samples_after_startup_window() {
        let mut reads = 0;
        let seed = condition(|| {
            let bit = if reads < 1024 { reads % 2 } else { 1 - reads % 2 };
            reads += 1;
            Ok(bit)
        }).unwrap();
        assert_eq!(reads, 2048);
        assert_eq!(&*seed, Sha256::digest([0xaa; 128]).as_slice());
    }

    #[test]
    fn adc_failure_after_startup_produces_no_seed() {
        let mut reads = 0;
        let outcome = condition(|| {
            reads += 1;
            if reads == 1100 {
                Err(EntropyError::Adc)
            } else {
                Ok(reads % 2)
            }
        });
        assert!(matches!(outcome, Err(EntropyError::Adc)));
        assert_eq!(reads, 1100);
    }
}
`
