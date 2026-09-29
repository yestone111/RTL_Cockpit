// 参数化加法器：内部例化两个 reg
module adder #(
    parameter WIDTH = 8
)(
    input  wire             clk,
    input  wire             rst_n,
    input  wire [WIDTH-1:0] a,
    input  wire [WIDTH-1:0] b,
    output wire [WIDTH-1:0] sum
);
    wire [WIDTH-1:0] a_r;
    wire [WIDTH-1:0] b_r;
    wire [WIDTH-1:0] sum_comb = a_r + b_r;

    reg_val #(WIDTH) u_reg_a (
        .clk   (clk),
        .rst_n (rst_n),
        .d     (a),
        .q     (a_r)
    );

    reg_val #(WIDTH) u_reg_b (
        .clk   (clk),
        .rst_n (rst_n),
        .d     (b),
        .q     (b_r)
    );

    reg_val #(WIDTH) u_reg_sum (
        .clk   (clk),
        .rst_n (rst_n),
        .d     (sum_comb),
        .q     (sum)
    );
endmodule
