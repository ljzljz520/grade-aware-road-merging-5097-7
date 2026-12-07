# 依据 EV-GATE-CONNECTED-20261207：「闸口真连通」结论的当时留档

- 留档时间：2026-12-07 09:53:10 (Asia/Shanghai)（构建脚本运行时刻；参照内 Survey 记录调查时刻 2026-12-07T00:40:00+08:00）
- 结论：**G-CBQ-E-N（高架中央桥北侧出站闸）→ 经实测北楼梯 GL-CBQ-EV-N、源件锁定楼梯 STAIR-01、公交站步行段 PED-W1 → P-BUS-01 → G-CBQ-G-N（地面中央桥北侧联票兑现闸）存在已核实有向步行链，全长 35.5m；七个裁决门全部通过，联票券 LQ-CBQ-B12-BT1 可在 G-CBQ-G-N 兑现。旧按站名配对 G-CBQ-E-S→G-CBQ-G-N 虽有跨层几何，却因授权入口侧为 north 而被 SIDE_DIRECTION 阻断，且 A 参照中仅有 verified:false 的 name-inferred 边，不得出票。**

## 1. 来源文件与哈希（sha256）

| 角色 | 路径 | sha256 |
| --- | --- | --- |
| nameSame | `projects/transfers/inputs/station-name-same.input.json` | `8a3089db3f5bb97d95f71aab8939327db26e031adeea37a9be9208002701d8c7` |
| gateConnected | `projects/transfers/inputs/gate-connected.input.json` | `87acff7d69545b499c9902373f8222a255dfb3988b854c3e6717afb21c8bb116` |
| sourceProject | `projects/road-merge-bridge-ramp.project.json` | `deadd3899328fdb63f2cf5dbc0be9d2bb74fa469bef0405b9ad609ebfa8299a2` |
| sourceFactory | `src/core/sample.js` | `04c07ee8a3756452bc4ef40daf7d154f7e236d07fbcaa76f7f2b47e9356bc963` |
| engine | `src/core/transfer.js` | `2f477c887948ed99e9f00067e5fa072094d059340166487745fa101d54cc4ee7` |
| paperGenerator | `src/core/paper-sheet.js` | `3162869ed2cee7a7f57428b92ce1703a74a90bd7455eb52ef17804ef859a242e` |

## 2. 从「闸口真连通」视角核对道路并线源件

共 11 项，全部一致：

| 核对 id | 类型 | 源件定位 | 结果 | 明细 |
| --- | --- | --- | --- | --- |
| X-BS01 | busStop | `BS-01` | ✅ OK | BS-01 中央桥公交站 (70,12) side=north routes=B12 |
| X-PBUS01 | pedNode | `P-BUS-01` | ✅ OK | P-BUS-01 (70,12,z=0) |
| X-PSTB | pedNode | `P-ST-B` | ✅ OK | P-ST-B (70,16,z=0) |
| X-PPBN | pedNode | `P-PB-N` | ✅ OK | P-PB-N (70,26,z=5.4) |
| X-PPBS | pedNode | `P-PB-S` | ✅ OK | P-PB-S (70,-26,z=5.4) |
| X-PST2 | pedNode | `P-ST2-B` | ✅ OK | P-ST2-B (70,-30,z=0) |
| X-STAIR01 | pedEdge | `STAIR-01` | ✅ OK | STAIR-01 P-ST-B↔P-PB-N levels=[0,2.7,5.4] steps=30 |
| X-PEDW1 | pedEdge | `PED-W1` | ✅ OK | PED-W1 P-BUS-01↔P-ST-B levels=[0,0] steps=- |
| X-PEDOB | pedEdge | `PED-OB` | ✅ OK | PED-OB P-PB-N↔P-PB-S levels=[5.4,5.4,5.4] steps=- |
| X-STAIR02 | pedEdge | `STAIR-02` | ✅ OK | STAIR-02 P-PB-S↔P-ST2-B levels=[5.4,2.7,0] steps=30 |
| X-EMAIN | road | `E-MAIN` | ✅ OK | E-MAIN elevation=9；核对点距折线 0m |

## 3. 可兑现换乘券

- 券号：**LQ-CBQ-B12-BT1**（票据 id `JT-CBQ-B12-BT1-G-CBQ-G-N`）
- 产品：联票·12路⇄中央桥高架快线（中央桥）（B12 ⇄ BT1）
- 到达闸口：`G-CBQ-E-N` 《高架中央桥站·北口闸机》（north侧 / out / z=9）
- **兑现闸口：`G-CBQ-G-N` 《地面中央桥站·北侧联票兑现闸口》（north侧 / in）**
- 步行链（约 35.5 m）：G-CBQ-E-N → P-PB-N → P-ST-B → P-BUS-01 → G-CBQ-G-N
- 边链：GL-CBQ-EV-N → STAIR-01 → PED-W1 → GL-CBQ-GN

| 裁决门 | 结果 | 依据 |
| --- | --- | --- |
| NAME_MATCH | ✅ | 中央桥站（elevated z=9） ↔ 中央桥站（ground z=0）｜站名组 NG-CBQ |
| TICKET_COVERS | ✅ | 联票产品 JT-CBQ-B12-BT1《联票·12路⇄中央桥高架快线（中央桥）》覆盖 B12 ⇄ BT1 |
| GATE_PRESENT | ✅ | 到达闸口 G-CBQ-E-N《高架中央桥站·北口闸机》侧=north 方向=out z=9 |
| REDEEM_GATE_PRESENT | ✅ | 兑现闸口 G-CBQ-G-N《地面中央桥站·北侧联票兑现闸口》侧=north 方向=in z=0｜联票核销=是 |
| GATE_OPERATIONAL | ✅ | 到达闸口运营状态：运营 |
| GATE_OPERATIONAL | ✅ | 兑现闸口运营状态：运营 |
| SIDE_DIRECTION | ✅ | 联票授权到达入口侧=north，实际到达闸口侧=north（一致）；到达闸方向 out（须可出站）✓；兑现闸方向 in（须可进站核销）✓ |
| GATE_CONNECTED | ✅ | 有向闸口步行图存在真连通链：G-CBQ-E-N → P-PB-N → P-ST-B → P-BUS-01 → G-CBQ-G-N（GL-CBQ-EV-N,STAIR-01,PED-W1,GL-CBQ-GN，约 35.5m） |

## 4. 候选矩阵（有限候选加速）

| 产品 | 到达闸 | 兑现闸 | 裁决 | 阻断门 |
| --- | --- | --- | --- | --- |
| JT-LX-B12-BT1 | — | G-LX-G-N | NAME_SAME_DEAD_TRANSFER | GATE_PRESENT、REDEEM_GATE_PRESENT、SIDE_DIRECTION、GATE_CONNECTED |
| JT-CBQ-B12-BT1 | G-CBQ-E-N | G-CBQ-G-N | REDEEMABLE_TRANSFER | — |
| JT-CBQ-B12-BT1 | G-CBQ-E-S | G-CBQ-G-N | NAME_SAME_DEAD_TRANSFER | SIDE_DIRECTION |
| JT-DQ-B12-BT1 | — | G-DQ-G-N | NAME_SAME_DEAD_TRANSFER | GATE_PRESENT、REDEEM_GATE_PRESENT、SIDE_DIRECTION、GATE_CONNECTED |

## 5. 「站名相同」参照 A 的对照（纸图样张）

- 6 个站点按 3 个同名组并点：全量站点对 15 → 同名配对 3，检索量下降 80%。
- A 共枚举 3 个有限候选，签发可兑现券 0 张。
- 中央桥旧配对 G-CBQ-E-S → G-CBQ-G-N：NAME_SAME_DEAD_TRANSFER，阻断 SIDE_DIRECTION、GATE_CONNECTED。
- 纸图样张：`projects/transfers/paper/name-same-paper-sheet.svg`（图号 PAPER-NAME-SAME-CBQ-01）。

## 6. 道路并线先例（按来源缩小重做范围的依据）

- `G-MAIN / E-MAIN` => **TOPOLOGICAL_JUNCTION**；阻断门 GAP_MAX、GAP_MEAN、NEAREST_MEAN、ELEVATION、CLASS；真转接链 TL-BH。
- 同构关系：道路场景中“投影重合的两条路”不等于可并线，须候选近距 + 标高/等级/转接多门裁决；
  换乘场景中“站名相同的两个站”不等于可换乘，须同名并点归集候选 + 闸口侧别/方向/已核实步行连通多门裁决。
- 重做范围按来源缩小：替换参照时复用 A 的站名并点组与站点/图幅帧，只对 B 新增的闸口、步行节点/边与接边来源重算。

## 7. 验收人复现路径

```bash
npm run build:project
```
```bash
node scripts/build-transfer-artifacts.mjs
```
```bash
node scripts/transfer-handoff.mjs
```
```bash
npm test
```
```bash
npm run smoke:dom
```

1. 打开 `projects/road-merge-bridge-ramp.project.json`，按本表第 2 节定位 BS-01、P-BUS-01、P-ST-B、P-PB-N、STAIR-01、PED-W1、E-MAIN。
2. 运行 `node scripts/transfer-handoff.mjs`，交接七个节拍（含道路并线先例核对）全部 PASS，退出码 0。
3. `npm run serve` 后访问 `/web/index.html`，进入「联票换乘」：先载入「站名相同」看到死换乘，再替换为「闸口真连通」，点击「从画布重放交接」，出现 LQ-CBQ-B12-BT1 @ G-CBQ-G-N 即完成。

