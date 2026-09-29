// 循环引用测试 A：node_a -> node_b -> node_a（验证递归截断）
module node_a (
    input  wire       clk,
    input  wire [7:0] din,
    output wire [7:0] dout
);
    node_b u_b (
        .clk  (clk),
        .din  (din),
        .dout (dout)
    );
endmodule
