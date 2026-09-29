// 循环引用测试 B
module node_b (
    input  wire       clk,
    input  wire [7:0] din,
    output wire [7:0] dout
);
    node_a u_a_back (
        .clk  (clk),
        .din  (din),
        .dout (dout)
    );
endmodule
