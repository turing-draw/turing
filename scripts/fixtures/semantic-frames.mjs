// 自写的纸卡工坊分镜；保留独立分镜数据以验证阅读位置、焦点和路线。
export const templateFrames = [
  {
    "id": "workshop-view-1",
    "title": "纸张配齐后交给样板台",
    "anchor": "station_053",
    "focus": [
      "station_053",
      "station_054",
      "link_049"
    ],
    "text": "输入是选色单；备料盒配齐彩纸包，交接单保留颜色和数量。"
  },
  {
    "id": "workshop-view-2",
    "title": "样板台画出折线稿",
    "anchor": "station_055",
    "focus": [
      "station_053",
      "station_055",
      "station_056",
      "link_051",
      "link_053"
    ],
    "text": "样板台沿纸样描出折线，产物是折线稿；彩纸包仍有独立的订单标记。"
  },
  {
    "id": "workshop-view-3",
    "title": "折线稿和彩纸包合成完整工单",
    "anchor": "station_057",
    "focus": [
      "station_054",
      "station_056",
      "station_057",
      "link_054",
      "link_055"
    ],
    "text": "两路输入是折线稿和彩纸包。装袋台核对编号，将两者合成完整工单并盖交接章。"
  }
];

export const overviewFrames = {
  "3": [
    {
      "id": "workshop-view-4",
      "title": "登记台记录订单卡",
      "anchor": "station_002",
      "focus": [
        "station_002",
        "station_003",
        "station_004"
      ],
      "text": "订单卡先进入登记台，再交给收单员和派单员；本景展示纸卡的形态变化。"
    },
    {
      "id": "workshop-view-5",
      "title": "传送篮运送工单袋",
      "anchor": "station_010",
      "focus": [
        "station_008",
        "station_009",
        "station_010"
      ],
      "text": "完整工单装入工单袋，经过传送篮到达拆袋台，收件员核对封口标记。"
    },
    {
      "id": "workshop-view-6",
      "title": "排班台填写顺序表",
      "anchor": "station_016",
      "focus": [
        "station_013",
        "station_014",
        "station_015",
        "station_016"
      ],
      "text": "收件架保存待取卡；排班台取出后填写顺序表，两处记录代表不同的交接阶段。"
    }
  ],
  "17": [
    {
      "id": "workshop-view-7",
      "title": "登记簿保存纸样编号",
      "anchor": "station_072",
      "focus": [
        "station_072"
      ],
      "text": "登记簿只记编号和颜色；纸样本体保存在样本柜，核对时按工单对应。"
    },
    {
      "id": "workshop-view-8",
      "title": "样本柜保存纸样本体",
      "anchor": "station_102",
      "focus": [
        "station_102"
      ],
      "text": "样本柜按编号保存纸样；纸样与登记簿的颜色、份数需要相互对应。"
    },
    {
      "id": "workshop-view-9",
      "title": "成品架保存折好纸卡",
      "anchor": "station_121",
      "focus": [
        "station_121"
      ],
      "text": "折好的纸卡先放入成品架，等待验收员检查；这一景只说明保存位置。"
    },
    {
      "id": "workshop-view-10",
      "title": "材料柜保存剩余彩纸",
      "anchor": "station_122",
      "focus": [
        "station_122"
      ],
      "text": "同批剩余彩纸回到材料柜，下一张订单按库存签领料，登记簿仍保留交接记录。"
    }
  ]
};
