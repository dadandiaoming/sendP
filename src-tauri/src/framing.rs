use crate::packet::{parse_hex, MAX_PACKET};
use serde::{Deserialize, Serialize};
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Framing {
    pub mode: String,
    pub delimiter: String,
    pub fixed: usize,
    pub offset: usize,
    pub width: usize,
    pub endian: String,
    pub adjustment: i64,
}
impl Default for Framing {
    fn default() -> Self {
        Self {
            mode: "raw".into(),
            delimiter: "0D 0A".into(),
            fixed: 16,
            offset: 0,
            width: 2,
            endian: "le".into(),
            adjustment: 2,
        }
    }
}
impl Framing {
    pub fn validate(&self) -> Result<(), String> {
        match self.mode.as_str() {
            "raw" => (),
            "delimiter" => {
                if parse_hex(&self.delimiter)?.is_empty() {
                    return Err("分隔符不能为空".into());
                }
            }
            "fixed" => {
                if self.fixed == 0 || self.fixed > MAX_PACKET {
                    return Err("固定帧长须为 1..1048576".into());
                }
            }
            "length" => {
                if ![1, 2, 4].contains(&self.width) || self.offset > MAX_PACKET - self.width {
                    return Err("非法长度字段位置或宽度".into());
                }
                if !["le", "be"].contains(&self.endian.as_str()) {
                    return Err("非法长度字节序".into());
                }
            }
            _ => return Err("未知分帧模式".into()),
        };
        Ok(())
    }
    pub fn extract(&self, buffer: &mut Vec<u8>) -> Result<Vec<Vec<u8>>, String> {
        let mut frames = vec![];
        let delimiter = if self.mode == "delimiter" {
            parse_hex(&self.delimiter)?
        } else {
            vec![]
        };
        loop {
            let size = match self.mode.as_str() {
                "raw" => buffer.len(),
                "fixed" => self.fixed,
                "delimiter" => match buffer.windows(delimiter.len()).position(|w| w == delimiter) {
                    Some(i) => i + delimiter.len(),
                    None => break,
                },
                "length" => {
                    if buffer.len() < self.offset + self.width {
                        break;
                    }
                    let slice = &buffer[self.offset..self.offset + self.width];
                    let mut n = 0i64;
                    if self.endian == "be" {
                        for b in slice {
                            n = (n << 8) | *b as i64;
                        }
                    } else {
                        for b in slice.iter().rev() {
                            n = (n << 8) | *b as i64;
                        }
                    }
                    let total = n.checked_add(self.adjustment).ok_or("长度溢出")?;
                    if total < (self.offset + self.width) as i64 || total > MAX_PACKET as i64 {
                        return Err("长度字段指向非法帧长".into());
                    }
                    total as usize
                }
                _ => return Err("未知分帧模式".into()),
            };
            if size == 0 || buffer.len() < size {
                break;
            }
            frames.push(buffer.drain(..size).collect());
        }
        if buffer.len() > MAX_PACKET {
            return Err("接收缓冲区超过 1 MiB，请检查分帧配置".into());
        }
        Ok(frames)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn delimiter_handles_fragmentation_and_coalescing() {
        let f = Framing {
            mode: "delimiter".into(),
            ..Default::default()
        };
        let mut b = vec![1, 13];
        assert!(f.extract(&mut b).unwrap().is_empty());
        b.extend([10, 2, 13, 10, 3]);
        assert_eq!(
            f.extract(&mut b).unwrap(),
            vec![vec![1, 13, 10], vec![2, 13, 10]]
        );
        assert_eq!(b, vec![3]);
    }
    #[test]
    fn length_and_fixed_frames() {
        let f = Framing {
            mode: "length".into(),
            width: 2,
            adjustment: 2,
            ..Default::default()
        };
        let mut b = vec![2, 0, 0xaa];
        assert!(f.extract(&mut b).unwrap().is_empty());
        b.extend([0xbb, 1, 0, 0xcc]);
        assert_eq!(
            f.extract(&mut b).unwrap(),
            vec![vec![2, 0, 0xaa, 0xbb], vec![1, 0, 0xcc]]
        );
        let f = Framing {
            mode: "fixed".into(),
            fixed: 2,
            ..Default::default()
        };
        let mut b = vec![1, 2, 3];
        assert_eq!(f.extract(&mut b).unwrap(), vec![vec![1, 2]]);
        assert_eq!(b, vec![3]);
    }
    #[test]
    fn rejects_invalid_frames() {
        assert!(Framing {
            mode: "delimiter".into(),
            delimiter: "".into(),
            ..Default::default()
        }
        .validate()
        .is_err());
        let f = Framing {
            mode: "length".into(),
            adjustment: -3,
            ..Default::default()
        };
        assert!(f.extract(&mut vec![0, 0]).is_err());
    }
}
