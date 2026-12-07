// Fragments of the deployed Tug of War contracts on BSC testnet (chain 97), plus every custom error so
// failure reasons decode to names. Source: contracts/abi in the tug-of-war repo. Shared tooling keeps this file name.
export const LAUNCHER_ABI = [
 {
  "type": "function",
  "name": "canCancel",
  "inputs": [],
  "outputs": [
   {
    "type": "bool",
    "name": "ok"
   },
   {
    "type": "bytes4",
    "name": "reason"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "canClaim",
  "inputs": [
   {
    "type": "address",
    "name": "player"
   }
  ],
  "outputs": [
   {
    "type": "bool",
    "name": "ok"
   },
   {
    "type": "bytes4",
    "name": "reason"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "canClaimCaptain",
  "inputs": [
   {
    "type": "address",
    "name": "captain"
   }
  ],
  "outputs": [
   {
    "type": "bool",
    "name": "ok"
   },
   {
    "type": "bytes4",
    "name": "reason"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "canContribute",
  "inputs": [
   {
    "type": "address",
    "name": "player"
   },
   {
    "type": "uint8",
    "name": "team"
   },
   {
    "type": "uint256",
    "name": "amount"
   }
  ],
  "outputs": [
   {
    "type": "bool",
    "name": "ok"
   },
   {
    "type": "bytes4",
    "name": "reason"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "canDepositCaptain",
  "inputs": [
   {
    "type": "address",
    "name": "captain"
   },
   {
    "type": "uint256",
    "name": "amount"
   }
  ],
  "outputs": [
   {
    "type": "bool",
    "name": "ok"
   },
   {
    "type": "bytes4",
    "name": "reason"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "canLaunch",
  "inputs": [],
  "outputs": [
   {
    "type": "bool",
    "name": "ok"
   },
   {
    "type": "bytes4",
    "name": "reason"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "canRefund",
  "inputs": [
   {
    "type": "address",
    "name": "player"
   }
  ],
  "outputs": [
   {
    "type": "bool",
    "name": "ok"
   },
   {
    "type": "bytes4",
    "name": "reason"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "cancel",
  "inputs": [],
  "outputs": [],
  "stateMutability": "nonpayable"
 },
 {
  "type": "function",
  "name": "captainDepositCap",
  "inputs": [],
  "outputs": [
   {
    "type": "uint256",
    "name": ""
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "captainTriggerFee",
  "inputs": [],
  "outputs": [
   {
    "type": "uint256",
    "name": ""
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "claim",
  "inputs": [],
  "outputs": [],
  "stateMutability": "nonpayable"
 },
 {
  "type": "function",
  "name": "claimCaptain",
  "inputs": [],
  "outputs": [],
  "stateMutability": "nonpayable"
 },
 {
  "type": "function",
  "name": "contribute",
  "inputs": [
   {
    "type": "uint8",
    "name": "team"
   }
  ],
  "outputs": [],
  "stateMutability": "payable"
 },
 {
  "type": "function",
  "name": "depositCaptain",
  "inputs": [],
  "outputs": [],
  "stateMutability": "payable"
 },
 {
  "type": "function",
  "name": "getCaptain",
  "inputs": [
   {
    "type": "address",
    "name": "captain"
   }
  ],
  "outputs": [
   {
    "type": "tuple",
    "name": "captainView",
    "components": [
     {
      "type": "uint8",
      "name": "team"
     },
     {
      "type": "bool",
      "name": "deposited"
     },
     {
      "type": "uint256",
      "name": "allocation"
     },
     {
      "type": "uint256",
      "name": "vested"
     },
     {
      "type": "uint256",
      "name": "claimed"
     },
     {
      "type": "uint256",
      "name": "claimable"
     },
     {
      "type": "uint64",
      "name": "vestEnd"
     }
    ]
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "getGame",
  "inputs": [],
  "outputs": [
   {
    "type": "tuple",
    "name": "game",
    "components": [
     {
      "type": "address",
      "name": "launcher"
     },
     {
      "type": "address",
      "name": "creator"
     },
     {
      "type": "address",
      "name": "factory"
     },
     {
      "type": "tuple",
      "name": "config",
      "components": [
       {
        "type": "string",
        "name": "name"
       },
       {
        "type": "string",
        "name": "symbol"
       },
       {
        "type": "string",
        "name": "meta"
       },
       {
        "type": "bytes32",
        "name": "salt"
       },
       {
        "type": "uint64",
        "name": "duration"
       },
       {
        "type": "uint256",
        "name": "minRaise"
       },
       {
        "type": "uint256",
        "name": "walletCap"
       },
       {
        "type": "address",
        "name": "captainBlue"
       },
       {
        "type": "address",
        "name": "captainRed"
       },
       {
        "type": "address",
        "name": "vaultFactory"
       },
       {
        "type": "uint16",
        "name": "maxBonusShareBps"
       },
       {
        "type": "uint256",
        "name": "captainMinDeposit"
       },
       {
        "type": "uint64",
        "name": "acceptWindow"
       },
       {
        "type": "uint16",
        "name": "captainAllocBps"
       },
       {
        "type": "uint64",
        "name": "captainVestDuration"
       },
       {
        "type": "uint16",
        "name": "captainShareBps"
       },
       {
        "type": "uint16",
        "name": "playerUnlockBps"
       },
       {
        "type": "uint64",
        "name": "playerVestDuration"
       },
       {
        "type": "address",
        "name": "quoteToken"
       }
      ]
     },
     {
      "type": "uint8",
      "name": "phase"
     },
     {
      "type": "tuple",
      "name": "captainDeposited",
      "components": [
       {
        "type": "bool",
        "name": "blue"
       },
       {
        "type": "bool",
        "name": "red"
       }
      ]
     },
     {
      "type": "uint64",
      "name": "acceptDeadline"
     },
     {
      "type": "uint64",
      "name": "gameStart"
     },
     {
      "type": "uint64",
      "name": "originalDeadline"
     },
     {
      "type": "uint64",
      "name": "deadline"
     },
     {
      "type": "uint8",
      "name": "extensionsUsed"
     },
     {
      "type": "uint16",
      "name": "currentWeightBps"
     },
     {
      "type": "uint256",
      "name": "raised"
     },
     {
      "type": "tuple",
      "name": "raisedByTeam",
      "components": [
       {
        "type": "uint256",
        "name": "blue"
       },
       {
        "type": "uint256",
        "name": "red"
       }
      ]
     },
     {
      "type": "tuple",
      "name": "pullByTeam",
      "components": [
       {
        "type": "uint256",
        "name": "blue"
       },
       {
        "type": "uint256",
        "name": "red"
       }
      ]
     },
     {
      "type": "tuple",
      "name": "playersByTeam",
      "components": [
       {
        "type": "uint256",
        "name": "blue"
       },
       {
        "type": "uint256",
        "name": "red"
       }
      ]
     },
     {
      "type": "uint16",
      "name": "ropeBps"
     },
     {
      "type": "uint256",
      "name": "autoLaunchRequestId"
     },
     {
      "type": "uint256",
      "name": "triggerBudget"
     },
     {
      "type": "bool",
      "name": "triggerScheduled"
     },
     {
      "type": "address",
      "name": "token"
     },
     {
      "type": "address",
      "name": "pool"
     },
     {
      "type": "address",
      "name": "vault"
     },
     {
      "type": "uint16",
      "name": "finalBlueShareBps"
     }
    ]
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "getPlayer",
  "inputs": [
   {
    "type": "address",
    "name": "player"
   }
  ],
  "outputs": [
   {
    "type": "tuple",
    "name": "playerView",
    "components": [
     {
      "type": "uint8",
      "name": "team"
     },
     {
      "type": "uint256",
      "name": "contribution"
     },
     {
      "type": "uint256",
      "name": "pull"
     },
     {
      "type": "uint256",
      "name": "baseEntitlement"
     },
     {
      "type": "uint256",
      "name": "bonusEntitlement"
     },
     {
      "type": "uint256",
      "name": "claimed"
     },
     {
      "type": "uint256",
      "name": "claimable"
     },
     {
      "type": "uint256",
      "name": "refundable"
     },
     {
      "type": "uint256",
      "name": "remainingCap"
     },
     {
      "type": "uint256",
      "name": "vested"
     },
     {
      "type": "uint64",
      "name": "vestEnd"
     }
    ]
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "getRules",
  "inputs": [],
  "outputs": [
   {
    "type": "tuple",
    "name": "rules",
    "components": [
     {
      "type": "uint16",
      "name": "buyTaxBps"
     },
     {
      "type": "uint16",
      "name": "sellTaxBps"
     },
     {
      "type": "uint16",
      "name": "vaultFeeBps"
     },
     {
      "type": "uint16",
      "name": "deflationFeeBps"
     },
     {
      "type": "uint16",
      "name": "captainShareBps"
     },
     {
      "type": "uint16",
      "name": "poolAllocBps"
     },
     {
      "type": "uint16",
      "name": "baseAllocBps"
     },
     {
      "type": "uint16",
      "name": "bonusAllocBps"
     },
     {
      "type": "uint16",
      "name": "captainAllocBps"
     },
     {
      "type": "uint16",
      "name": "maxBonusShareBps"
     },
     {
      "type": "uint64",
      "name": "captainVestDuration"
     },
     {
      "type": "uint32",
      "name": "taxDuration"
     },
     {
      "type": "uint32",
      "name": "antiFarmerDuration"
     },
     {
      "type": "uint16",
      "name": "startWeightBps"
     },
     {
      "type": "uint64",
      "name": "overtimeWindow"
     },
     {
      "type": "uint64",
      "name": "overtimeExtension"
     },
     {
      "type": "uint64",
      "name": "minOvertimeExtension"
     },
     {
      "type": "uint64",
      "name": "maxOvertimeDuration"
     },
     {
      "type": "uint64",
      "name": "launchGrace"
     },
     {
      "type": "uint16",
      "name": "playerUnlockBps"
     },
     {
      "type": "uint64",
      "name": "playerVestDuration"
     },
     {
      "type": "uint16",
      "name": "royaltyBps"
     }
    ]
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "launch",
  "inputs": [],
  "outputs": [],
  "stateMutability": "nonpayable"
 },
 {
  "type": "function",
  "name": "nextOvertimeExtension",
  "inputs": [],
  "outputs": [
   {
    "type": "uint64",
    "name": ""
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "previewContribute",
  "inputs": [
   {
    "type": "uint8",
    "name": "team"
   },
   {
    "type": "uint256",
    "name": "amount"
   }
  ],
  "outputs": [
   {
    "type": "uint256",
    "name": "pull"
   },
   {
    "type": "uint16",
    "name": "newRopeBps"
   },
   {
    "type": "bool",
    "name": "wouldTriggerOvertime"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "refund",
  "inputs": [],
  "outputs": [],
  "stateMutability": "nonpayable"
 },
 {
  "type": "function",
  "name": "triggerFeeRefundable",
  "inputs": [
   {
    "type": "address",
    "name": "captain"
   }
  ],
  "outputs": [
   {
    "type": "uint256",
    "name": ""
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "withdrawTriggerBudget",
  "inputs": [],
  "outputs": [],
  "stateMutability": "nonpayable"
 },
 {
  "type": "event",
  "name": "Contributed",
  "inputs": [
   {
    "type": "address",
    "name": "player",
    "indexed": true
   },
   {
    "type": "uint8",
    "name": "team",
    "indexed": true
   },
   {
    "type": "uint256",
    "name": "amount",
    "indexed": false
   },
   {
    "type": "uint256",
    "name": "pull",
    "indexed": false
   },
   {
    "type": "uint16",
    "name": "weightBps",
    "indexed": false
   },
   {
    "type": "uint16",
    "name": "ropeBps",
    "indexed": false
   }
  ],
  "anonymous": false
 },
 {
  "type": "error",
  "name": "AcceptWindowClosed",
  "inputs": []
 },
 {
  "type": "error",
  "name": "AcceptWindowOpen",
  "inputs": []
 },
 {
  "type": "error",
  "name": "AlreadyLaunched",
  "inputs": []
 },
 {
  "type": "error",
  "name": "BelowCaptainMinimum",
  "inputs": []
 },
 {
  "type": "error",
  "name": "BelowCreationFloor",
  "inputs": []
 },
 {
  "type": "error",
  "name": "BelowMinRaise",
  "inputs": []
 },
 {
  "type": "error",
  "name": "BuyInClosed",
  "inputs": []
 },
 {
  "type": "error",
  "name": "BuyInOpen",
  "inputs": []
 },
 {
  "type": "error",
  "name": "CaptainAlreadyIn",
  "inputs": []
 },
 {
  "type": "error",
  "name": "CaptainDepositCapExceeded",
  "inputs": []
 },
 {
  "type": "error",
  "name": "CaptainsNotIn",
  "inputs": []
 },
 {
  "type": "error",
  "name": "CreationFloorUnavailable",
  "inputs": []
 },
 {
  "type": "error",
  "name": "GameCancelled",
  "inputs": []
 },
 {
  "type": "error",
  "name": "GameNotStarted",
  "inputs": []
 },
 {
  "type": "error",
  "name": "InsufficientTriggerFee",
  "inputs": []
 },
 {
  "type": "error",
  "name": "InvalidTeam",
  "inputs": []
 },
 {
  "type": "error",
  "name": "InvalidTriggerPayment",
  "inputs": []
 },
 {
  "type": "error",
  "name": "LaunchGraceExpired",
  "inputs": []
 },
 {
  "type": "error",
  "name": "MinRaiseMet",
  "inputs": []
 },
 {
  "type": "error",
  "name": "NotCancellable",
  "inputs": []
 },
 {
  "type": "error",
  "name": "NotCaptain",
  "inputs": []
 },
 {
  "type": "error",
  "name": "NotLaunched",
  "inputs": []
 },
 {
  "type": "error",
  "name": "NotTriggerFunder",
  "inputs": []
 },
 {
  "type": "error",
  "name": "NothingToClaim",
  "inputs": []
 },
 {
  "type": "error",
  "name": "NothingToRefund",
  "inputs": []
 },
 {
  "type": "error",
  "name": "OnlyTriggerService",
  "inputs": []
 },
 {
  "type": "error",
  "name": "TeamLocked",
  "inputs": []
 },
 {
  "type": "error",
  "name": "TransferFailed",
  "inputs": []
 },
 {
  "type": "error",
  "name": "TriggerBudgetLocked",
  "inputs": []
 },
 {
  "type": "error",
  "name": "TriggerFeeUnavailable",
  "inputs": []
 },
 {
  "type": "error",
  "name": "WalletCapExceeded",
  "inputs": []
 },
 {
  "type": "error",
  "name": "WrongQuoteAsset",
  "inputs": []
 },
 {
  "type": "error",
  "name": "ZeroContribution",
  "inputs": []
 }
] as const;
export const FACTORY_ABI = [
 {
  "type": "function",
  "name": "defaultConfig",
  "inputs": [],
  "outputs": [
   {
    "type": "tuple",
    "name": "config",
    "components": [
     {
      "type": "string",
      "name": "name"
     },
     {
      "type": "string",
      "name": "symbol"
     },
     {
      "type": "string",
      "name": "meta"
     },
     {
      "type": "bytes32",
      "name": "salt"
     },
     {
      "type": "uint64",
      "name": "duration"
     },
     {
      "type": "uint256",
      "name": "minRaise"
     },
     {
      "type": "uint256",
      "name": "walletCap"
     },
     {
      "type": "address",
      "name": "captainBlue"
     },
     {
      "type": "address",
      "name": "captainRed"
     },
     {
      "type": "address",
      "name": "vaultFactory"
     },
     {
      "type": "uint16",
      "name": "maxBonusShareBps"
     },
     {
      "type": "uint256",
      "name": "captainMinDeposit"
     },
     {
      "type": "uint64",
      "name": "acceptWindow"
     },
     {
      "type": "uint16",
      "name": "captainAllocBps"
     },
     {
      "type": "uint64",
      "name": "captainVestDuration"
     },
     {
      "type": "uint16",
      "name": "captainShareBps"
     },
     {
      "type": "uint16",
      "name": "playerUnlockBps"
     },
     {
      "type": "uint64",
      "name": "playerVestDuration"
     },
     {
      "type": "address",
      "name": "quoteToken"
     }
    ]
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "encodeConfig",
  "inputs": [
   {
    "type": "tuple",
    "name": "config",
    "components": [
     {
      "type": "string",
      "name": "name"
     },
     {
      "type": "string",
      "name": "symbol"
     },
     {
      "type": "string",
      "name": "meta"
     },
     {
      "type": "bytes32",
      "name": "salt"
     },
     {
      "type": "uint64",
      "name": "duration"
     },
     {
      "type": "uint256",
      "name": "minRaise"
     },
     {
      "type": "uint256",
      "name": "walletCap"
     },
     {
      "type": "address",
      "name": "captainBlue"
     },
     {
      "type": "address",
      "name": "captainRed"
     },
     {
      "type": "address",
      "name": "vaultFactory"
     },
     {
      "type": "uint16",
      "name": "maxBonusShareBps"
     },
     {
      "type": "uint256",
      "name": "captainMinDeposit"
     },
     {
      "type": "uint64",
      "name": "acceptWindow"
     },
     {
      "type": "uint16",
      "name": "captainAllocBps"
     },
     {
      "type": "uint64",
      "name": "captainVestDuration"
     },
     {
      "type": "uint16",
      "name": "captainShareBps"
     },
     {
      "type": "uint16",
      "name": "playerUnlockBps"
     },
     {
      "type": "uint64",
      "name": "playerVestDuration"
     },
     {
      "type": "address",
      "name": "quoteToken"
     }
    ]
   }
  ],
  "outputs": [
   {
    "type": "bytes",
    "name": "data"
   }
  ],
  "stateMutability": "pure"
 },
 {
  "type": "function",
  "name": "gameAt",
  "inputs": [
   {
    "type": "uint256",
    "name": "index"
   }
  ],
  "outputs": [
   {
    "type": "address",
    "name": "launcher"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "gamesCount",
  "inputs": [],
  "outputs": [
   {
    "type": "uint256",
    "name": ""
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "gamesOfPage",
  "inputs": [
   {
    "type": "address",
    "name": "captain"
   },
   {
    "type": "uint256",
    "name": "offset"
   },
   {
    "type": "uint256",
    "name": "limit"
   }
  ],
  "outputs": [
   {
    "type": "address[]",
    "name": "games"
   },
   {
    "type": "uint256",
    "name": "total"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "isLauncher",
  "inputs": [
   {
    "type": "address",
    "name": "launcher"
   }
  ],
  "outputs": [
   {
    "type": "bool",
    "name": ""
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "limits",
  "inputs": [],
  "outputs": [
   {
    "type": "tuple",
    "name": "configLimits",
    "components": [
     {
      "type": "tuple",
      "name": "duration",
      "components": [
       {
        "type": "uint64",
        "name": "min"
       },
       {
        "type": "uint64",
        "name": "max"
       }
      ]
     },
     {
      "type": "tuple",
      "name": "acceptWindow",
      "components": [
       {
        "type": "uint64",
        "name": "min"
       },
       {
        "type": "uint64",
        "name": "max"
       }
      ]
     },
     {
      "type": "tuple",
      "name": "captainVestDuration",
      "components": [
       {
        "type": "uint64",
        "name": "min"
       },
       {
        "type": "uint64",
        "name": "max"
       }
      ]
     },
     {
      "type": "tuple",
      "name": "maxBonusShareBps",
      "components": [
       {
        "type": "uint16",
        "name": "min"
       },
       {
        "type": "uint16",
        "name": "max"
       }
      ]
     },
     {
      "type": "tuple",
      "name": "captainAllocBps",
      "components": [
       {
        "type": "uint16",
        "name": "min"
       },
       {
        "type": "uint16",
        "name": "max"
       }
      ]
     },
     {
      "type": "tuple",
      "name": "captainShareBps",
      "components": [
       {
        "type": "uint16",
        "name": "min"
       },
       {
        "type": "uint16",
        "name": "max"
       }
      ]
     },
     {
      "type": "uint256",
      "name": "minRaiseFloor"
     },
     {
      "type": "bool",
      "name": "creationFloorAvailable"
     },
     {
      "type": "tuple",
      "name": "playerUnlockBps",
      "components": [
       {
        "type": "uint16",
        "name": "min"
       },
       {
        "type": "uint16",
        "name": "max"
       }
      ]
     },
     {
      "type": "tuple",
      "name": "playerVestDuration",
      "components": [
       {
        "type": "uint64",
        "name": "min"
       },
       {
        "type": "uint64",
        "name": "max"
       }
      ]
     }
    ]
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "pairedVaultFactory",
  "inputs": [],
  "outputs": [
   {
    "type": "address",
    "name": ""
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "portal",
  "inputs": [],
  "outputs": [
   {
    "type": "address",
    "name": ""
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "predictToken",
  "inputs": [
   {
    "type": "bytes32",
    "name": "salt"
   }
  ],
  "outputs": [
   {
    "type": "address",
    "name": "token"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "quoteLimits",
  "inputs": [
   {
    "type": "address",
    "name": "quoteToken"
   }
  ],
  "outputs": [
   {
    "type": "tuple",
    "name": "",
    "components": [
     {
      "type": "uint256",
      "name": "minRaiseFloor"
     },
     {
      "type": "uint256",
      "name": "captainMinDeposit"
     },
     {
      "type": "uint256",
      "name": "captainDepositCap"
     },
     {
      "type": "uint256",
      "name": "walletCap"
     },
     {
      "type": "uint256",
      "name": "unit"
     },
     {
      "type": "bool",
      "name": "available"
     }
    ]
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "tokenImplementation",
  "inputs": [],
  "outputs": [
   {
    "type": "address",
    "name": ""
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "validateConfig",
  "inputs": [
   {
    "type": "tuple",
    "name": "config",
    "components": [
     {
      "type": "string",
      "name": "name"
     },
     {
      "type": "string",
      "name": "symbol"
     },
     {
      "type": "string",
      "name": "meta"
     },
     {
      "type": "bytes32",
      "name": "salt"
     },
     {
      "type": "uint64",
      "name": "duration"
     },
     {
      "type": "uint256",
      "name": "minRaise"
     },
     {
      "type": "uint256",
      "name": "walletCap"
     },
     {
      "type": "address",
      "name": "captainBlue"
     },
     {
      "type": "address",
      "name": "captainRed"
     },
     {
      "type": "address",
      "name": "vaultFactory"
     },
     {
      "type": "uint16",
      "name": "maxBonusShareBps"
     },
     {
      "type": "uint256",
      "name": "captainMinDeposit"
     },
     {
      "type": "uint64",
      "name": "acceptWindow"
     },
     {
      "type": "uint16",
      "name": "captainAllocBps"
     },
     {
      "type": "uint64",
      "name": "captainVestDuration"
     },
     {
      "type": "uint16",
      "name": "captainShareBps"
     },
     {
      "type": "uint16",
      "name": "playerUnlockBps"
     },
     {
      "type": "uint64",
      "name": "playerVestDuration"
     },
     {
      "type": "address",
      "name": "quoteToken"
     }
    ]
   }
  ],
  "outputs": [
   {
    "type": "bool",
    "name": "ok"
   },
   {
    "type": "bytes4",
    "name": "reason"
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "event",
  "name": "TugLauncherCreated",
  "inputs": [
   {
    "type": "address",
    "name": "launcher",
    "indexed": true
   },
   {
    "type": "address",
    "name": "creator",
    "indexed": false
   },
   {
    "type": "address",
    "name": "captainBlue",
    "indexed": true
   },
   {
    "type": "address",
    "name": "captainRed",
    "indexed": true
   },
   {
    "type": "bytes32",
    "name": "salt",
    "indexed": false
   }
  ],
  "anonymous": false
 },
 {
  "type": "error",
  "name": "AcceptWindowOutOfRange",
  "inputs": []
 },
 {
  "type": "error",
  "name": "BlockedTokenNameOrSymbol",
  "inputs": []
 },
 {
  "type": "error",
  "name": "CaptainAllocOutOfRange",
  "inputs": []
 },
 {
  "type": "error",
  "name": "CaptainDepositExceedsWalletCap",
  "inputs": []
 },
 {
  "type": "error",
  "name": "CaptainShareOutOfRange",
  "inputs": []
 },
 {
  "type": "error",
  "name": "CaptainVestDurationOutOfRange",
  "inputs": []
 },
 {
  "type": "error",
  "name": "CreationFloorUnavailable",
  "inputs": []
 },
 {
  "type": "error",
  "name": "DurationOutOfRange",
  "inputs": []
 },
 {
  "type": "error",
  "name": "InvalidCaptainMinDeposit",
  "inputs": []
 },
 {
  "type": "error",
  "name": "InvalidCaptains",
  "inputs": []
 },
 {
  "type": "error",
  "name": "InvalidSalt",
  "inputs": []
 },
 {
  "type": "error",
  "name": "InvalidVaultFactory",
  "inputs": []
 },
 {
  "type": "error",
  "name": "InvalidWalletCap",
  "inputs": []
 },
 {
  "type": "error",
  "name": "MaxBonusShareOutOfRange",
  "inputs": []
 },
 {
  "type": "error",
  "name": "MinRaiseBelowCreationFloor",
  "inputs": []
 },
 {
  "type": "error",
  "name": "NameScreeningUnavailable",
  "inputs": []
 },
 {
  "type": "error",
  "name": "NonCanonicalConfig",
  "inputs": []
 },
 {
  "type": "error",
  "name": "PlayerUnlockOutOfRange",
  "inputs": []
 },
 {
  "type": "error",
  "name": "PlayerVestDurationOutOfRange",
  "inputs": []
 },
 {
  "type": "error",
  "name": "ZeroMinRaise",
  "inputs": []
 }
] as const;
export const PORTAL_ABI = [
 {
  "type": "function",
  "name": "SALT_LOCK_FEE",
  "inputs": [],
  "outputs": [
   {
    "type": "uint256",
    "name": ""
   }
  ],
  "stateMutability": "view"
 },
 {
  "type": "function",
  "name": "newLauncher",
  "inputs": [
   {
    "type": "address",
    "name": "launcherFactory"
   },
   {
    "type": "bytes",
    "name": "data"
   }
  ],
  "outputs": [
   {
    "type": "address",
    "name": "launcher"
   }
  ],
  "stateMutability": "payable"
 }
] as const;
export const EXTERNAL_ERRORS = [
 {
  "type": "error",
  "name": "InvalidSaltLockPayment",
  "inputs": []
 },
 {
  "type": "error",
  "name": "DescriptionTooLong",
  "inputs": []
 },
 {
  "type": "error",
  "name": "InvalidDistribution",
  "inputs": []
 },
 {
  "type": "error",
  "name": "GameIndexOutOfRange",
  "inputs": []
 }
] as const;
export const VaultABI = LAUNCHER_ABI;
