# A fake fill, rejected on testnet

Coattail copies at no worse than the leader's own price, minus the follower's tolerance. If a leader could fake that price, they could set every follower's floor to almost zero and then sandwich them. So the reactive contract counts a fill only when both legs went to and came from the Uniswap v3 pool for that token pair. It works out the pool address with CREATE2 arithmetic, which runs inside the ReactVM.

The leader ran the attack with [FakeVenue](../../src/mocks/FakeVenue.sol), their own contract: [0x09bd984c972a6e8e1de6aab7bc428009170b0466ff5531ba1f77d571e0127341](https://sepolia.basescan.org/tx/0x09bd984c972a6e8e1de6aab7bc428009170b0466ff5531ba1f77d571e0127341) "sold" cUSDC for 1 wei of cWETH. Both deployed Coattail engines follow this leader. Right after, the leader made one real swap on Uniswap v3: [0x90808d9a6092f1161cd635f72bf4ff0eb952f190017ea27e4c247cc7a86735d5](https://sepolia.basescan.org/tx/0x90808d9a6092f1161cd635f72bf4ff0eb952f190017ea27e4c247cc7a86735d5).

### v2 engine [`0xd7d2e5c2bff5eff3e5ced64c0852a0124464aa9e`](https://lasna.reactscan.net/address/0xd7d2e5c2bff5eff3e5ced64c0852a0124464aa9e)

- **Fake fill rejected** on Lasna: [0xf6f4cacfb7239ee5b1b58c75783ecf443123ff7d36b9af2b765cfc139f1663a3](https://lasna.reactscan.net/tx/0xf6f4cacfb7239ee5b1b58c75783ecf443123ff7d36b9af2b765cfc139f1663a3). Tokens went to `0xCA7c8C6edB47d80A47851A624D06149A5A53CDaF` and came from `0xCA7c8C6edB47d80A47851A624D06149A5A53CDaF`, the leader's own contract, not a Uniswap v3 pool.
- Real trade seen as leader trade #194: [0x3a244b3c9a36c817faad6e0678817b38a0cca20203a80734534ef1ffecaac3b1](https://lasna.reactscan.net/tx/0x3a244b3c9a36c817faad6e0678817b38a0cca20203a80734534ef1ffecaac3b1)
- Base Sepolia vault `0xFF16065D0E23c9f4530305007C59Df82CaD12A09`: nothing done for the fake fill; real trade copied, [0xb341b33a1fd3a5c857749a1cad61f414b78086dfe07e6c86051a99b60f2ae8f4](https://sepolia.basescan.org/tx/0xb341b33a1fd3a5c857749a1cad61f414b78086dfe07e6c86051a99b60f2ae8f4)
- Unichain Sepolia vault `0x0a162e3233c0E0429104474C3DAD4132BD62cc9D`: nothing done for the fake fill; real trade copied, [0xbcff891ff49be484747cd2c2afa4d1e210bb9a8fbdec56052a0abb0343fd65e1](https://sepolia.uniscan.xyz/tx/0xbcff891ff49be484747cd2c2afa4d1e210bb9a8fbdec56052a0abb0343fd65e1)

### v3 engine [`0xc58ea31800d45d7cfa977b379aacfe80c48db99c`](https://lasna.reactscan.net/address/0xc58ea31800d45d7cfa977b379aacfe80c48db99c)

- **Fake fill rejected** on Lasna: [0xc419902e83183ccab1ce6f6c84db8cbaa3c04659be69f113913d227c887b56d3](https://lasna.reactscan.net/tx/0xc419902e83183ccab1ce6f6c84db8cbaa3c04659be69f113913d227c887b56d3). Tokens went to `0xCA7c8C6edB47d80A47851A624D06149A5A53CDaF` and came from `0xCA7c8C6edB47d80A47851A624D06149A5A53CDaF`, the leader's own contract, not a Uniswap v3 pool.
- Real trade seen as leader trade #50: [0x3ce51a8cc5319abaf20dc634edf17ce0b0e1eff2fd61d6ac74e5d4084b1670b2](https://lasna.reactscan.net/tx/0x3ce51a8cc5319abaf20dc634edf17ce0b0e1eff2fd61d6ac74e5d4084b1670b2)
- Base Sepolia vault `0xcE017A66A11fF64290c70802DaDE83DC1798E881`: nothing done for the fake fill; real trade copied, [0x19d8ff543cc4e429a159779de6320eee76b3d8f896f4152e6b6527ac7af2b8c6](https://sepolia.basescan.org/tx/0x19d8ff543cc4e429a159779de6320eee76b3d8f896f4152e6b6527ac7af2b8c6)
- Unichain Sepolia vault `0xDF95bdac5e0e496C4b7ED325C367782BEdBBdE89`: nothing done for the fake fill; real trade copied, [0xf8dea89c68982404a9935eba05611cebe2aa99ec532d7ff2f0041532f0dd9074](https://sepolia.uniscan.xyz/tx/0xf8dea89c68982404a9935eba05611cebe2aa99ec532d7ff2f0041532f0dd9074)

Both engines rejected the fake fill and none of the four vaults acted on it. Both engines saw the real trade right after it as usual.

Re-run: `npm run trade -- fake`, then `npm run fake-report`.
